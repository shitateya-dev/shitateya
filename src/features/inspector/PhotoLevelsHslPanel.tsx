import {
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Download,
  FileJson,
  Redo2,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  attachActiveDragAbortListeners,
  isImeComposingKeyEvent,
  matchesActivePointerId,
  normalizeNumericDraftText,
  releasePointerCaptureSafely,
  trySetPointerCapture,
} from "../../app/pointerImeGuards";
import type { HistogramBuckets } from "../../app/studioTypes";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import {
  photoCompareEyedropperActions,
  usePhotoCompareEyedropperState,
} from "../photo/photoCompareEyedropperStore";
import { TONE_EYEDROPPER_OPTIONS } from "../photo/toneBalanceEyedropper";
import { InspectorSlider } from "./InspectorSlider";
import {
  areLevelsHslSnapshotsEqual,
  cloneLevelsHslSnapshot,
  copyLevelsHslToClipboard,
  countActivePhotoLevelsHslFavorites,
  countLevelsHslDiffItems,
  createLevelsHslHistory,
  deletePhotoLevelsHslRecipe,
  exportPhotoLevelsHslPackJson,
  filterAndSortPhotoLevelsHslRecipes,
  getLevelsHslClipboard,
  hasLevelsHslClipboard,
  importPhotoLevelsHslPackJson,
  type LevelsHslHistoryState,
  type LevelsHslSnapshot,
  loadPhotoLevelsHslRecipeState,
  type PhotoLevelsHslDuplicateMode,
  type PhotoLevelsHslRecipe,
  type PhotoLevelsHslRecipeState,
  recordLevelsHslHistory,
  redoLevelsHslHistory,
  savePhotoLevelsHslRecipe,
  savePhotoLevelsHslRecipeState,
  subscribeLevelsHslClipboard,
  togglePhotoLevelsHslFavorite,
  undoLevelsHslHistory,
} from "./photoLevelsHslPresetStore";

const LH_DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100";

type LhFeedbackTone = "ok" | "warn" | "error";

const LH_FEEDBACK_TONE_CLASS: Record<LhFeedbackTone, string> = {
  ok: "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]",
  warn: "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]",
  error: "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]",
};

const ACTIVE_CHANNEL_TEXT_CLASS: Record<LevelsChannelId, string> = {
  rgb: "text-[var(--text-primary)]",
  r: "text-[var(--btn-danger-fg)]",
  g: "text-[var(--tone-emerald-fg)]",
  b: "text-[var(--tone-blue-fg)]",
};

const CHANNEL_DOT_BG_CLASS: Record<LevelsChannelId, string> = {
  rgb: "bg-[var(--text-primary)]",
  r: "bg-[var(--axis-x-fg)]",
  g: "bg-[var(--axis-y-fg)]",
  b: "bg-[var(--axis-z-fg)]",
};

// ---------------------------------------------------------------------------
// Levels (レベル補正) Pure Data & Pixel Evaluation
// ---------------------------------------------------------------------------

export type LevelsChannelId = "rgb" | "r" | "g" | "b";
export type LevelsNumericField =
  "inputBlack" | "gamma" | "inputWhite" | "outputBlack" | "outputWhite";

export interface LevelsChannelSpec {
  /** Input black point in [0..253] */
  inputBlack: number;
  /** Midtone gamma in [0.1..9.99] (1.0 = neutral, >1 brightens midtones, <1 darkens midtones) */
  gamma: number;
  /** Input white point in [2..255] (always >= inputBlack + 2) */
  inputWhite: number;
  /** Output black point in [0..255] */
  outputBlack: number;
  /** Output white point in [0..255] */
  outputWhite: number;
}

export interface LevelsState {
  rgb: LevelsChannelSpec;
  r: LevelsChannelSpec;
  g: LevelsChannelSpec;
  b: LevelsChannelSpec;
}

export interface LevelsChannelMeta {
  readonly id: LevelsChannelId;
  readonly label: string;
  readonly strokeHex: string;
  readonly fillRgba: string;
}

export const LEVELS_CHANNELS: readonly LevelsChannelMeta[] = [
  { id: "rgb", label: "RGB", strokeHex: "#e6e8ec", fillRgba: "rgba(210, 214, 224, 0.28)" },
  { id: "r", label: "R", strokeHex: "#d95b5b", fillRgba: "rgba(217, 91, 91, 0.34)" },
  { id: "g", label: "G", strokeHex: "#4eb873", fillRgba: "rgba(78, 184, 115, 0.32)" },
  { id: "b", label: "B", strokeHex: "#4b8df8", fillRgba: "rgba(75, 141, 248, 0.34)" },
];

const MIN_INPUT_GAP = 2;
const MIN_GAMMA = 0.1;
const MAX_GAMMA = 9.99;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function roundTo(value: number, digits = 2): number {
  const safe = Number.isFinite(value) ? value : 0;
  const factor = 10 ** digits;
  const rounded = Math.round(safe * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function createDefaultLevelsChannel(): LevelsChannelSpec {
  return {
    inputBlack: 0,
    gamma: 1,
    inputWhite: 255,
    outputBlack: 0,
    outputWhite: 255,
  };
}

export function createDefaultLevelsState(): LevelsState {
  return {
    rgb: createDefaultLevelsChannel(),
    r: createDefaultLevelsChannel(),
    g: createDefaultLevelsChannel(),
    b: createDefaultLevelsChannel(),
  };
}

export function normalizeLevelsChannel(
  spec: Partial<LevelsChannelSpec> | null | undefined,
): LevelsChannelSpec {
  const rawBlack = Math.round(clamp(spec?.inputBlack ?? 0, 0, 255 - MIN_INPUT_GAP));
  const rawWhite = Math.round(clamp(spec?.inputWhite ?? 255, MIN_INPUT_GAP, 255));
  const inputBlack = Math.min(rawBlack, rawWhite - MIN_INPUT_GAP);
  const inputWhite = Math.max(rawWhite, inputBlack + MIN_INPUT_GAP);
  const gamma = roundTo(clamp(spec?.gamma ?? 1, MIN_GAMMA, MAX_GAMMA), 2);
  const outputBlack = Math.round(clamp(spec?.outputBlack ?? 0, 0, 255));
  const outputWhite = Math.round(clamp(spec?.outputWhite ?? 255, 0, 255));
  return {
    inputBlack,
    gamma,
    inputWhite,
    outputBlack,
    outputWhite,
  };
}

export function areLevelsChannelsEqual(a: LevelsChannelSpec, b: LevelsChannelSpec): boolean {
  const na = normalizeLevelsChannel(a);
  const nb = normalizeLevelsChannel(b);
  return (
    na.inputBlack === nb.inputBlack &&
    Math.abs(na.gamma - nb.gamma) < 1e-6 &&
    na.inputWhite === nb.inputWhite &&
    na.outputBlack === nb.outputBlack &&
    na.outputWhite === nb.outputWhite
  );
}

export function areLevelsStatesEqual(a: LevelsState, b: LevelsState): boolean {
  return (
    areLevelsChannelsEqual(a.rgb, b.rgb) &&
    areLevelsChannelsEqual(a.r, b.r) &&
    areLevelsChannelsEqual(a.g, b.g) &&
    areLevelsChannelsEqual(a.b, b.b)
  );
}

export function isLevelsChannelNeutral(spec: LevelsChannelSpec): boolean {
  const n = normalizeLevelsChannel(spec);
  return (
    n.inputBlack === 0 &&
    n.inputWhite === 255 &&
    Math.abs(n.gamma - 1) < 0.005 &&
    n.outputBlack === 0 &&
    n.outputWhite === 255
  );
}

export function isLevelsStateNeutral(state: LevelsState): boolean {
  return (
    isLevelsChannelNeutral(state.rgb) &&
    isLevelsChannelNeutral(state.r) &&
    isLevelsChannelNeutral(state.g) &&
    isLevelsChannelNeutral(state.b)
  );
}

export function parseLevelsNumericDraft(
  field: LevelsNumericField,
  rawText: string,
  currentSpec: LevelsChannelSpec,
): number | null {
  const normalized = normalizeNumericDraftText(rawText);
  if (normalized.length === 0) return null;
  if (!/^\+?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return null;
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0 || Object.is(parsed, -0)) return null;
  if (field === "gamma" && parsed < MIN_GAMMA) return null;
  const base = normalizeLevelsChannel(currentSpec);
  const next = normalizeLevelsChannel({ ...base, [field]: parsed });
  return next[field];
}

function readTextFileSafely(file: File): Promise<string> {
  if (typeof file.text === "function") {
    try {
      return Promise.resolve(file.text());
    } catch (err) {
      return Promise.reject(err);
    }
  }
  if (typeof FileReader === "undefined") {
    return Promise.reject(new Error("FileReader is unavailable"));
  }
  return new Promise<string>((resolve, reject) => {
    try {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") {
          resolve(reader.result);
        } else {
          reject(new Error("Failed to read file as text"));
        }
      };
      reader.onerror = () => reject(reader.error ?? new Error("File read error"));
      reader.onabort = () => reject(new Error("File read aborted"));
      reader.readAsText(file);
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Evaluates a single channel value in [0..1] through Photoshop-compatible Levels math.
 */
export function evaluateLevelsChannel(value01: number, spec: LevelsChannelSpec): number {
  const n = normalizeLevelsChannel(spec);
  const v = clamp01(value01);
  const inBlack = n.inputBlack / 255;
  const inWhite = n.inputWhite / 255;
  const span = Math.max(1 / 255, inWhite - inBlack);
  const normalized = clamp01((v - inBlack) / span);
  const gammaApplied = normalized > 0 ? normalized ** (1 / n.gamma) : 0;
  const outBlack = n.outputBlack / 255;
  const outWhite = n.outputWhite / 255;
  return clamp01(outBlack + gammaApplied * (outWhite - outBlack));
}

/**
 * Evaluates an RGB [0..1] pixel through per-channel (R/G/B) levels followed by master RGB levels.
 */
export function applyLevelsToRgb(
  rgb: readonly [number, number, number],
  state: LevelsState,
): [number, number, number] {
  const r = evaluateLevelsChannel(evaluateLevelsChannel(rgb[0], state.r), state.rgb);
  const g = evaluateLevelsChannel(evaluateLevelsChannel(rgb[1], state.g), state.rgb);
  const b = evaluateLevelsChannel(evaluateLevelsChannel(rgb[2], state.b), state.rgb);
  return [r, g, b];
}

export function buildLevelsLut(state: LevelsState): {
  r: Uint8Array;
  g: Uint8Array;
  b: Uint8Array;
} {
  const r = new Uint8Array(256);
  const g = new Uint8Array(256);
  const b = new Uint8Array(256);
  for (let i = 0; i < 256; i += 1) {
    const v = i / 255;
    r[i] = Math.round(evaluateLevelsChannel(evaluateLevelsChannel(v, state.r), state.rgb) * 255);
    g[i] = Math.round(evaluateLevelsChannel(evaluateLevelsChannel(v, state.g), state.rgb) * 255);
    b[i] = Math.round(evaluateLevelsChannel(evaluateLevelsChannel(v, state.b), state.rgb) * 255);
  }
  return { r, g, b };
}

/**
 * Maps gamma [0.1..9.99] to normalized handle position [0.05..0.95] between inputBlack and inputWhite.
 * 0.5 corresponds to neutral gamma 1.0; moving left increases gamma (brighter), right decreases gamma (darker).
 */
export function gammaToMidtoneRatio(gamma: number): number {
  const g = clamp(gamma, MIN_GAMMA, MAX_GAMMA);
  if (g >= 1) {
    const t = Math.log10(g) / Math.log10(MAX_GAMMA);
    return clamp(0.5 - 0.45 * t, 0.05, 0.5);
  }
  const t = Math.log10(1 / g) / Math.log10(1 / MIN_GAMMA);
  return clamp(0.5 + 0.45 * t, 0.5, 0.95);
}

/**
 * Inverse of gammaToMidtoneRatio.
 */
export function midtoneRatioToGamma(ratio: number): number {
  const r = clamp(ratio, 0.05, 0.95);
  if (r <= 0.5) {
    const t = (0.5 - r) / 0.45;
    return roundTo(clamp(MAX_GAMMA ** t, 1, MAX_GAMMA), 2);
  }
  const t = (r - 0.5) / 0.45;
  return roundTo(clamp(MIN_GAMMA ** t, MIN_GAMMA, 1), 2);
}

/**
 * Computes auto-levels input black/white clip points from a 256-bin histogram.
 */
export function computeAutoLevelsChannel(
  bins: ArrayLike<number>,
  clipRatio = 0.005,
): LevelsChannelSpec {
  const safeClip = clamp(clipRatio, 0, 0.15);
  let total = 0;
  for (let i = 0; i < Math.min(256, bins.length); i += 1) {
    const c = Number(bins[i] ?? 0);
    if (Number.isFinite(c) && c > 0) total += c;
  }
  if (total <= 0) {
    return createDefaultLevelsChannel();
  }

  const lowThreshold = total * safeClip;
  const highThreshold = total * (1 - safeClip);
  let cumulative = 0;
  let black = 0;
  let white = 255;
  let foundBlack = false;

  for (let i = 0; i < 256; i += 1) {
    const c = Math.max(0, Number(bins[i] ?? 0));
    cumulative += c;
    if (!foundBlack && cumulative > lowThreshold) {
      black = i;
      foundBlack = true;
    }
    if (cumulative >= highThreshold) {
      white = i;
      break;
    }
  }

  if (white - black < 4) {
    return createDefaultLevelsChannel();
  }

  return normalizeLevelsChannel({
    inputBlack: black,
    gamma: 1,
    inputWhite: white,
    outputBlack: 0,
    outputWhite: 255,
  });
}

export function computeAutoLevelsFromHistogram(
  histogram: HistogramBuckets | null | undefined,
  channel: LevelsChannelId = "rgb",
  clipRatio = 0.005,
): LevelsChannelSpec {
  if (!histogram) return createDefaultLevelsChannel();
  const bins =
    channel === "r"
      ? histogram.r
      : channel === "g"
        ? histogram.g
        : channel === "b"
          ? histogram.b
          : histogram.luma;
  return computeAutoLevelsChannel(bins, clipRatio);
}

export function applyAutoLevelsToState(
  state: LevelsState,
  histogram: HistogramBuckets | null | undefined,
  channel: LevelsChannelId,
  clipRatio = 0.005,
): LevelsState {
  return {
    ...state,
    [channel]: computeAutoLevelsFromHistogram(histogram, channel, clipRatio),
  };
}

// ---------------------------------------------------------------------------
// 8-Band HSL / Selective Color Mixer Pure Data & Pixel Evaluation
// ---------------------------------------------------------------------------

export type HslChromaticBandId =
  "red" | "orange" | "yellow" | "green" | "aqua" | "blue" | "purple" | "magenta";

export type HslColorBandId = "master" | HslChromaticBandId;

export interface HslAdjustmentValues {
  /** Hue shift in degrees [-180..+180] */
  hue: number;
  /** Saturation shift [-100..+100] */
  saturation: number;
  /** Lightness shift [-100..+100] */
  lightness: number;
}

export type HslMixerState = Record<HslColorBandId, HslAdjustmentValues>;

export interface HslColorBandMeta {
  readonly id: HslColorBandId;
  readonly label: string;
  readonly shortLabel: string;
  readonly englishLabel: string;
  readonly centerHueDeg: number | null;
  readonly swatchHex: string;
}

export const HSL_CHROMATIC_BANDS: readonly (HslColorBandMeta & {
  readonly id: HslChromaticBandId;
  readonly centerHueDeg: number;
})[] = [
  {
    id: "red",
    label: "レッド",
    shortLabel: "赤",
    englishLabel: "Red",
    centerHueDeg: 0,
    swatchHex: "#e05555",
  },
  {
    id: "orange",
    label: "オレンジ",
    shortLabel: "橙",
    englishLabel: "Orange",
    centerHueDeg: 30,
    swatchHex: "#e88c38",
  },
  {
    id: "yellow",
    label: "イエロー",
    shortLabel: "黄",
    englishLabel: "Yellow",
    centerHueDeg: 60,
    swatchHex: "#e0c844",
  },
  {
    id: "green",
    label: "グリーン",
    shortLabel: "緑",
    englishLabel: "Green",
    centerHueDeg: 120,
    swatchHex: "#4eb873",
  },
  {
    id: "aqua",
    label: "アクア",
    shortLabel: "水",
    englishLabel: "Aqua",
    centerHueDeg: 180,
    swatchHex: "#38adc4",
  },
  {
    id: "blue",
    label: "ブルー",
    shortLabel: "青",
    englishLabel: "Blue",
    centerHueDeg: 240,
    swatchHex: "#4b8df8",
  },
  {
    id: "purple",
    label: "パープル",
    shortLabel: "紫",
    englishLabel: "Purple",
    centerHueDeg: 280,
    swatchHex: "#9662e8",
  },
  {
    id: "magenta",
    label: "マゼンタ",
    shortLabel: "桃",
    englishLabel: "Magenta",
    centerHueDeg: 320,
    swatchHex: "#d958a0",
  },
];

export const HSL_COLOR_BANDS: readonly HslColorBandMeta[] = [
  {
    id: "master",
    label: "マスター",
    shortLabel: "全体",
    englishLabel: "Master",
    centerHueDeg: null,
    swatchHex: "#d8dce6",
  },
  ...HSL_CHROMATIC_BANDS,
];

export const ZERO_HSL_ADJUSTMENT: HslAdjustmentValues = {
  hue: 0,
  saturation: 0,
  lightness: 0,
};

export function createDefaultHslMixerState(): HslMixerState {
  return {
    master: { ...ZERO_HSL_ADJUSTMENT },
    red: { ...ZERO_HSL_ADJUSTMENT },
    orange: { ...ZERO_HSL_ADJUSTMENT },
    yellow: { ...ZERO_HSL_ADJUSTMENT },
    green: { ...ZERO_HSL_ADJUSTMENT },
    aqua: { ...ZERO_HSL_ADJUSTMENT },
    blue: { ...ZERO_HSL_ADJUSTMENT },
    purple: { ...ZERO_HSL_ADJUSTMENT },
    magenta: { ...ZERO_HSL_ADJUSTMENT },
  };
}

export function normalizeHslAdjustment(
  values: Partial<HslAdjustmentValues> | null | undefined,
): HslAdjustmentValues {
  return {
    hue: Math.round(clamp(values?.hue ?? 0, -180, 180)),
    saturation: Math.round(clamp(values?.saturation ?? 0, -100, 100)),
    lightness: Math.round(clamp(values?.lightness ?? 0, -100, 100)),
  };
}

export function areHslMixerStatesEqual(a: HslMixerState, b: HslMixerState): boolean {
  return HSL_COLOR_BANDS.every((band) => {
    const ba = a[band.id];
    const bb = b[band.id];
    return ba.hue === bb.hue && ba.saturation === bb.saturation && ba.lightness === bb.lightness;
  });
}

export function isHslBandNeutral(values: HslAdjustmentValues): boolean {
  return (
    Math.abs(values.hue) < 0.001 &&
    Math.abs(values.saturation) < 0.001 &&
    Math.abs(values.lightness) < 0.001
  );
}

export function isHslMixerNeutral(state: HslMixerState): boolean {
  return HSL_COLOR_BANDS.every((band) => isHslBandNeutral(state[band.id]));
}

export function updateHslBand(
  state: HslMixerState,
  bandId: HslColorBandId,
  patch: Partial<HslAdjustmentValues>,
): HslMixerState {
  return {
    ...state,
    [bandId]: normalizeHslAdjustment({
      ...state[bandId],
      ...patch,
    }),
  };
}

export function resetHslBand(state: HslMixerState, bandId: HslColorBandId): HslMixerState {
  return {
    ...state,
    [bandId]: { ...ZERO_HSL_ADJUSTMENT },
  };
}

/**
 * Converts RGB in [0..1] to HSL with hue in [0, 360), saturation in [0, 1], lightness in [0, 1].
 */
export function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const cr = clamp01(r);
  const cg = clamp01(g);
  const cb = clamp01(b);
  const max = Math.max(cr, cg, cb);
  const min = Math.min(cr, cg, cb);
  const delta = max - min;
  const l = (max + min) / 2;

  if (delta <= 1e-7) {
    return [0, 0, l];
  }

  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h = 0;
  if (max === cr) {
    h = ((cg - cb) / delta + (cg < cb ? 6 : 0)) * 60;
  } else if (max === cg) {
    h = ((cb - cr) / delta + 2) * 60;
  } else {
    h = ((cr - cg) / delta + 4) * 60;
  }
  const wrappedHue = ((h % 360) + 360) % 360;
  return [wrappedHue, clamp01(s), clamp01(l)];
}

/**
 * Converts HSL (hue in degrees, saturation [0..1], lightness [0..1]) back to RGB [0..1].
 */
export function hslToRgb(hDeg: number, s: number, l: number): [number, number, number] {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  const cs = clamp01(s);
  const cl = clamp01(l);

  if (cs <= 1e-7) {
    return [cl, cl, cl];
  }

  const q = cl < 0.5 ? cl * (1 + cs) : cl + cs - cl * cs;
  const p = 2 * cl - q;

  const hue2rgb = (tIn: number): number => {
    let t = tIn;
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };

  return [clamp01(hue2rgb(h + 1 / 3)), clamp01(hue2rgb(h)), clamp01(hue2rgb(h - 1 / 3))];
}

function smoothstep01(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

/**
 * Computes a partition-of-unity raised-cosine band weight in [0..1] for any hue in [0..360).
 * Each band peaks at 1.0 at its center hue and falls cleanly to 0.0 at its immediate neighbor centers.
 */
export function computeHslBandWeight(hueDeg: number, bandId: HslChromaticBandId): number {
  const h = ((hueDeg % 360) + 360) % 360;
  const idx = HSL_CHROMATIC_BANDS.findIndex((b) => b.id === bandId);
  if (idx < 0) return 0;

  const count = HSL_CHROMATIC_BANDS.length;
  const center = HSL_CHROMATIC_BANDS[idx].centerHueDeg;
  const prevCenter = HSL_CHROMATIC_BANDS[(idx - 1 + count) % count].centerHueDeg;
  const nextCenter = HSL_CHROMATIC_BANDS[(idx + 1) % count].centerHueDeg;

  const leftSpan = (center - prevCenter + 360) % 360;
  const rightSpan = (nextCenter - center + 360) % 360;

  // Signed circular offset from center in [-180, 180)
  let offset = ((h - center + 540) % 360) - 180;
  if (offset === -180 && center === 0) {
    offset = 180;
  }

  if (offset === 0) return 1;
  if (offset < 0) {
    const dist = -offset;
    if (dist >= leftSpan) return 0;
    return 0.5 * (1 + Math.cos((Math.PI * dist) / leftSpan));
  }
  if (offset >= rightSpan) return 0;
  return 0.5 * (1 + Math.cos((Math.PI * offset) / rightSpan));
}

/**
 * Pure pixel evaluator for Master + 8-band selective HSL mixer.
 */
export function applyHslMixerToRgb(
  rgb: readonly [number, number, number],
  mixer: HslMixerState,
): [number, number, number] {
  const r = clamp01(rgb[0]);
  const g = clamp01(rgb[1]);
  const b = clamp01(rgb[2]);

  if (isHslMixerNeutral(mixer)) {
    return [r, g, b];
  }

  const [h, s, l] = rgbToHsl(r, g, b);
  const chromaMask = smoothstep01(s / 0.08);

  let deltaHue = mixer.master.hue;
  let deltaSat = mixer.master.saturation;
  let deltaLight = mixer.master.lightness;

  if (chromaMask > 0) {
    for (const band of HSL_CHROMATIC_BANDS) {
      const adj = mixer[band.id];
      if (isHslBandNeutral(adj)) continue;
      const weight = computeHslBandWeight(h, band.id) * chromaMask;
      if (weight <= 0) continue;
      deltaHue += adj.hue * weight;
      deltaSat += adj.saturation * weight;
      deltaLight += adj.lightness * weight;
    }
  }

  const nextH = (((h + deltaHue) % 360) + 360) % 360;

  const satFactor = clamp(deltaSat / 100, -1, 1);
  const nextS = satFactor >= 0 ? s + (1 - s) * satFactor : s * (1 + satFactor);

  const lightFactor = clamp(deltaLight / 100, -1, 1);
  const nextL = lightFactor >= 0 ? l + (1 - l) * lightFactor : l * (1 + lightFactor);

  return hslToRgb(nextH, clamp01(nextS), clamp01(nextL));
}

// ---------------------------------------------------------------------------
// Interactive Levels Drag Controller (exclusive track lock + local draft)
// ---------------------------------------------------------------------------

export type LevelsDragTrack = "input" | "output";
export type LevelsDragHandle =
  "input-black" | "gamma" | "input-white" | "output-black" | "output-white";

export interface LevelsDragControllerOptions {
  onDraft: (channel: LevelsChannelId, spec: LevelsChannelSpec | null) => void;
  onCommit: (channel: LevelsChannelId, spec: LevelsChannelSpec) => void;
  onRelease?: (track: LevelsDragTrack, pointerId: number, captured: boolean) => void;
}

interface LevelsDragSession {
  track: LevelsDragTrack;
  handle: LevelsDragHandle;
  channel: LevelsChannelId;
  pointerId: number;
  startSpec: LevelsChannelSpec;
  currentSpec: LevelsChannelSpec;
  captured: boolean;
  cleanupAbort: () => void;
}

function applyHandleValue(
  startSpec: LevelsChannelSpec,
  handle: LevelsDragHandle,
  rawValue: number,
): LevelsChannelSpec {
  if (handle === "input-black") {
    return normalizeLevelsChannel({
      ...startSpec,
      inputBlack: Math.min(Math.round(rawValue), startSpec.inputWhite - MIN_INPUT_GAP),
    });
  }
  if (handle === "input-white") {
    return normalizeLevelsChannel({
      ...startSpec,
      inputWhite: Math.max(Math.round(rawValue), startSpec.inputBlack + MIN_INPUT_GAP),
    });
  }
  if (handle === "gamma") {
    return normalizeLevelsChannel({
      ...startSpec,
      gamma: rawValue,
    });
  }
  if (handle === "output-black") {
    return normalizeLevelsChannel({
      ...startSpec,
      outputBlack: Math.round(rawValue),
    });
  }
  return normalizeLevelsChannel({
    ...startSpec,
    outputWhite: Math.round(rawValue),
  });
}

export function createLevelsDragController(options: LevelsDragControllerOptions) {
  let session: LevelsDragSession | null = null;

  const isDragging = () => session !== null;
  const activeTrack = () => session?.track ?? null;

  const cancel = (track?: LevelsDragTrack, pointerId?: number): boolean => {
    const active = session;
    if (!active) return false;
    if (track !== undefined && active.track !== track) return false;
    if (pointerId !== undefined && !matchesActivePointerId(active.pointerId, pointerId)) {
      return false;
    }
    session = null;
    active.cleanupAbort();
    options.onRelease?.(active.track, active.pointerId, active.captured);
    options.onDraft(active.channel, null);
    return true;
  };

  const start = (
    track: LevelsDragTrack,
    handle: LevelsDragHandle,
    channel: LevelsChannelId,
    pointerId: number,
    startSpec: LevelsChannelSpec,
    initialValue: number,
    button: number,
    captured = false,
  ): boolean => {
    if (button !== 0) return false;
    // Exclusive track lock: ignore conflicting starts while a drag is active
    if (session) return false;
    const normalizedStart = normalizeLevelsChannel(startSpec);
    const nextSpec = applyHandleValue(normalizedStart, handle, initialValue);
    const cleanupAbort = attachActiveDragAbortListeners({
      onCancel: () => {
        cancel(track, pointerId);
      },
    });
    session = {
      track,
      handle,
      channel,
      pointerId,
      startSpec: normalizedStart,
      currentSpec: nextSpec,
      captured,
      cleanupAbort,
    };
    options.onDraft(channel, nextSpec);
    return true;
  };

  const setCaptured = (track: LevelsDragTrack, pointerId: number, captured: boolean): void => {
    if (
      session &&
      session.track === track &&
      matchesActivePointerId(session.pointerId, pointerId)
    ) {
      session.captured = captured;
    }
  };

  const update = (track: LevelsDragTrack, pointerId: number, rawValue: number): boolean => {
    const active = session;
    if (!active || active.track !== track || !matchesActivePointerId(active.pointerId, pointerId)) {
      return false;
    }
    const nextSpec = applyHandleValue(active.startSpec, active.handle, rawValue);
    if (areLevelsChannelsEqual(nextSpec, active.currentSpec)) return false;
    active.currentSpec = nextSpec;
    options.onDraft(active.channel, nextSpec);
    return true;
  };

  const end = (track: LevelsDragTrack, pointerId: number): boolean => {
    const active = session;
    if (!active || active.track !== track || !matchesActivePointerId(active.pointerId, pointerId)) {
      return false;
    }
    session = null;
    active.cleanupAbort();
    options.onRelease?.(active.track, active.pointerId, active.captured);
    options.onDraft(active.channel, null);
    if (!areLevelsChannelsEqual(active.currentSpec, active.startSpec)) {
      options.onCommit(active.channel, active.currentSpec);
      return true;
    }
    return false;
  };

  const dispose = (): void => {
    if (session) cancel();
  };

  return {
    isDragging,
    activeTrack,
    start,
    setCaptured,
    update,
    end,
    cancel,
    dispose,
  };
}

// ---------------------------------------------------------------------------
// Interactive Dark Pro UI Panel Component
// ---------------------------------------------------------------------------

export interface PhotoLevelsHslPanelProps {
  levels?: LevelsState;
  hsl?: HslMixerState;
  histogram?: HistogramBuckets | null;
  disabled?: boolean;
  initialLevelsChannel?: LevelsChannelId;
  initialHslBand?: HslColorBandId;
  onLevelsChange?: (next: LevelsState) => void;
  onHslChange?: (next: HslMixerState) => void;
  /** Optional initial state for the custom recipe library section. */
  defaultRecipesOpen?: boolean;
  /** Optional initial state for the JSON share pack drawer. */
  defaultShareOpen?: boolean;
  /** Optional storage override for isolated tests. */
  recipeStorage?: Storage | null;
}

interface NumericDraftState {
  field: LevelsNumericField;
  channel: LevelsChannelId;
  startValue: number;
  text: string;
}

function buildLevelsHistogramPath(
  histogram: HistogramBuckets | null | undefined,
  channel: LevelsChannelId,
  width = 256,
  height = 84,
): string | null {
  if (!histogram) return null;
  const bins =
    channel === "r"
      ? histogram.r
      : channel === "g"
        ? histogram.g
        : channel === "b"
          ? histogram.b
          : histogram.luma;
  const maxVal = Math.max(1, histogram.maxCount);
  const parts: string[] = [`M 0 ${height}`];
  for (let i = 0; i < 256; i += 2) {
    const x = ((i / 255) * width).toFixed(1);
    const norm = Math.min(1, (bins[i] ?? 0) / maxVal);
    const y = (height - norm * (height - 6)).toFixed(1);
    parts.push(`L ${x} ${y}`);
  }
  parts.push(`L ${width} ${height} Z`);
  return parts.join(" ");
}

function formatRgbHex(rgb: readonly [number, number, number]): string {
  const toHex = (v: number) =>
    Math.round(clamp01(v) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(rgb[0])}${toHex(rgb[1])}${toHex(rgb[2])}`;
}

export function PhotoLevelsHslPanel({
  levels: controlledLevels,
  hsl: controlledHsl,
  histogram = null,
  disabled = false,
  initialLevelsChannel = "rgb",
  initialHslBand = "master",
  onLevelsChange,
  onHslChange,
  defaultRecipesOpen = true,
  defaultShareOpen = false,
  recipeStorage,
}: PhotoLevelsHslPanelProps) {
  const outputGradId = useId();
  const [localLevels, setLocalLevels] = useState<LevelsState>(() => createDefaultLevelsState());
  const [localHsl, setLocalHsl] = useState<HslMixerState>(() => createDefaultHslMixerState());
  const [activeLevelsChannel, setActiveLevelsChannel] =
    useState<LevelsChannelId>(initialLevelsChannel);
  const [activeHslBand, setActiveHslBand] = useState<HslColorBandId>(initialHslBand);
  const [draftLevelsSpec, setDraftLevelsSpec] = useState<{
    channel: LevelsChannelId;
    spec: LevelsChannelSpec;
  } | null>(null);
  const [numericDraft, setNumericDraft] = useState<NumericDraftState | null>(null);
  const numericDraftRef = useRef<NumericDraftState | null>(null);
  numericDraftRef.current = numericDraft;
  const numericEditSettledRef = useRef(true);
  const activeNumericInputRef = useRef<HTMLInputElement | null>(null);
  const numericAlertActiveRef = useRef(false);
  const activeChannelRef = useRef(activeLevelsChannel);
  activeChannelRef.current = activeLevelsChannel;

  // Dedicated Undo/Redo history, A/B comparison, clipboard, and custom recipes state.
  const [history, setHistory] = useState<LevelsHslHistoryState>(() => createLevelsHslHistory());
  const [snapshotA, setSnapshotA] = useState<LevelsHslSnapshot | null>(null);
  const [snapshotB, setSnapshotB] = useState<LevelsHslSnapshot | null>(null);
  const [abView, setAbView] = useState<"a" | "b" | null>(null);
  const abViewRef = useRef(abView);
  abViewRef.current = abView;
  const [hasClipboard, setHasClipboard] = useState<boolean>(() => hasLevelsHslClipboard());
  const [recipeState, setRecipeState] = useState<PhotoLevelsHslRecipeState>(() =>
    loadPhotoLevelsHslRecipeState(recipeStorage),
  );
  const recipeStateRef = useRef(recipeState);
  recipeStateRef.current = recipeState;
  const [recipesOpen, setRecipesOpen] = useState(defaultRecipesOpen);
  const [shareOpen, setShareOpen] = useState(defaultShareOpen);
  const [recipeName, setRecipeName] = useState("");
  const recipeNameRef = useRef(recipeName);
  recipeNameRef.current = recipeName;
  const [recipeMemo, setRecipeMemo] = useState("");
  const recipeMemoRef = useRef(recipeMemo);
  recipeMemoRef.current = recipeMemo;
  const [recipeQuery, setRecipeQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [duplicateMode, setDuplicateMode] = useState<PhotoLevelsHslDuplicateMode>("skip");
  const duplicateModeRef = useRef(duplicateMode);
  duplicateModeRef.current = duplicateMode;
  const [feedback, setFeedback] = useState<{ tone: LhFeedbackTone; message: string } | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const importBusyRef = useRef(false);
  const [exportBusy, setExportBusy] = useState(false);
  const exportBusyRef = useRef(false);
  const [focusedAuxInput, setFocusedAuxInput] = useState<
    "recipeName" | "recipeMemo" | "recipeSearch" | "jsonText" | null
  >(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastEmittedRef = useRef<LevelsHslSnapshot | null>(null);
  const prevStorageRef = useRef(recipeStorage);
  const mountedRef = useRef(true);
  const asyncGenRef = useRef(0);
  const revokeTimersRef = useRef<Map<ReturnType<typeof setTimeout>, string>>(new Map());
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const compareEyedropperState = usePhotoCompareEyedropperState();

  const levels = controlledLevels ?? localLevels;
  const hsl = controlledHsl ?? localHsl;
  const latestLevelsRef = useRef(levels);
  latestLevelsRef.current = levels;
  const latestHslRef = useRef(hsl);
  latestHslRef.current = hsl;
  const activeHslBandRef = useRef(activeHslBand);
  activeHslBandRef.current = activeHslBand;
  const latestControlledLevelsRef = useRef(controlledLevels);
  latestControlledLevelsRef.current = controlledLevels;
  const latestControlledHslRef = useRef(controlledHsl);
  latestControlledHslRef.current = controlledHsl;
  const latestOnLevelsChangeRef = useRef(onLevelsChange);
  latestOnLevelsChangeRef.current = onLevelsChange;
  const latestOnHslChangeRef = useRef(onHslChange);
  latestOnHslChangeRef.current = onHslChange;

  const inputTrackRef = useRef<SVGSVGElement>(null);
  const outputTrackRef = useRef<SVGSVGElement>(null);
  const activeInputDragRef = useRef<{
    handle: LevelsDragHandle;
    startSpec: LevelsChannelSpec;
  } | null>(null);
  const windowFallbackCleanupRef = useRef<(() => void) | null>(null);

  const cleanupWindowFallback = useCallback(() => {
    if (windowFallbackCleanupRef.current) {
      const fn = windowFallbackCleanupRef.current;
      windowFallbackCleanupRef.current = null;
      fn();
    }
  }, []);

  const clearPendingRevokeTimers = useCallback(() => {
    for (const [timer, url] of revokeTimersRef.current.entries()) {
      clearTimeout(timer);
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore revoke errors during cleanup.
      }
    }
    revokeTimersRef.current.clear();
  }, []);

  const clearNumericAlertIfActive = useCallback(() => {
    if (!numericAlertActiveRef.current) return;
    numericAlertActiveRef.current = false;
    setFeedback(null);
  }, []);

  const cancelNumericEdit = useCallback(() => {
    numericEditSettledRef.current = true;
    numericDraftRef.current = null;
    setNumericDraft(null);
    clearNumericAlertIfActive();
  }, [clearNumericAlertIfActive]);

  const cancelNumericEditAndBlur = useCallback(() => {
    cancelNumericEdit();
    const inputEl = activeNumericInputRef.current;
    activeNumericInputRef.current = null;
    if (inputEl && typeof inputEl.blur === "function") {
      inputEl.blur();
    }
  }, [cancelNumericEdit]);

  const commitLevels = (next: LevelsState) => {
    if (disabledRef.current) return;
    const currentLevels = latestLevelsRef.current;
    const currentHsl = latestHslRef.current;
    if (areLevelsStatesEqual(next, currentLevels)) return;
    const prevSnap: LevelsHslSnapshot = {
      levels: currentLevels,
      hsl: currentHsl,
    };
    const nextSnap: LevelsHslSnapshot = { levels: next, hsl: currentHsl };
    setHistory((h) => recordLevelsHslHistory(h, prevSnap, nextSnap));
    if (abViewRef.current === "a") {
      abViewRef.current = "b";
      setAbView("b");
    }
    lastEmittedRef.current = cloneLevelsHslSnapshot(nextSnap);
    latestLevelsRef.current = next;
    if (!latestControlledLevelsRef.current) {
      setLocalLevels(next);
    }
    latestOnLevelsChangeRef.current?.(next);
  };

  const commitHsl = (next: HslMixerState) => {
    if (disabledRef.current) return;
    const currentLevels = latestLevelsRef.current;
    const currentHsl = latestHslRef.current;
    if (areHslMixerStatesEqual(next, currentHsl)) return;
    const prevSnap: LevelsHslSnapshot = {
      levels: currentLevels,
      hsl: currentHsl,
    };
    const nextSnap: LevelsHslSnapshot = { levels: currentLevels, hsl: next };
    setHistory((h) => recordLevelsHslHistory(h, prevSnap, nextSnap));
    if (abViewRef.current === "a") {
      abViewRef.current = "b";
      setAbView("b");
    }
    lastEmittedRef.current = cloneLevelsHslSnapshot(nextSnap);
    latestHslRef.current = next;
    if (!latestControlledHslRef.current) {
      setLocalHsl(next);
    }
    latestOnHslChangeRef.current?.(next);
  };

  const applySnapshotDirectly = (target: LevelsHslSnapshot, recordUndo: boolean) => {
    if (disabledRef.current) return;
    const clean = cloneLevelsHslSnapshot(target);
    const prevSnap: LevelsHslSnapshot = {
      levels: latestLevelsRef.current,
      hsl: latestHslRef.current,
    };
    if (recordUndo) {
      setHistory((h) => recordLevelsHslHistory(h, prevSnap, clean));
    }
    lastEmittedRef.current = clean;
    latestLevelsRef.current = clean.levels;
    latestHslRef.current = clean.hsl;
    if (!latestControlledLevelsRef.current) {
      setLocalLevels(clean.levels);
    }
    if (!latestControlledHslRef.current) {
      setLocalHsl(clean.hsl);
    }
    if (!areLevelsStatesEqual(clean.levels, prevSnap.levels)) {
      latestOnLevelsChangeRef.current?.(clean.levels);
    }
    if (!areHslMixerStatesEqual(clean.hsl, prevSnap.hsl)) {
      latestOnHslChangeRef.current?.(clean.hsl);
    }
  };

  useEffect(() => {
    setHasClipboard(hasLevelsHslClipboard());
    return subscribeLevelsHslClipboard(() => {
      setHasClipboard(hasLevelsHslClipboard());
    });
  }, []);

  useEffect(() => {
    if (prevStorageRef.current === recipeStorage) return;
    prevStorageRef.current = recipeStorage;
    asyncGenRef.current += 1;
    importBusyRef.current = false;
    setImportBusy(false);
    exportBusyRef.current = false;
    setExportBusy(false);
    cleanupWindowFallback();
    dragControllerRef.current?.cancel();
    cancelNumericEditAndBlur();
    setFocusedAuxInput(null);
    setRecipeName("");
    setRecipeMemo("");
    setRecipeQuery("");
    setFavoritesOnly(false);
    setJsonText("");
    numericAlertActiveRef.current = false;
    setFeedback(null);
    if (recipeStorage !== undefined) {
      const loaded = loadPhotoLevelsHslRecipeState(recipeStorage);
      recipeStateRef.current = loaded;
      setRecipeState(loaded);
    }
  }, [recipeStorage, cleanupWindowFallback, cancelNumericEditAndBlur]);

  // Reset per-layer Undo/Redo & A/B only on true external controlled prop changes.
  useEffect(() => {
    if (!controlledLevels && !controlledHsl) return;
    const incoming: LevelsHslSnapshot = { levels, hsl };
    if (lastEmittedRef.current && areLevelsHslSnapshotsEqual(incoming, lastEmittedRef.current)) {
      return;
    }
    if (lastEmittedRef.current !== null) {
      cleanupWindowFallback();
      dragControllerRef.current?.cancel();
      cancelNumericEditAndBlur();
      setFocusedAuxInput(null);
      numericAlertActiveRef.current = false;
      setFeedback(null);
      setHistory(createLevelsHslHistory());
      setSnapshotA(null);
      setSnapshotB(null);
      abViewRef.current = null;
      setAbView(null);
    }
    lastEmittedRef.current = cloneLevelsHslSnapshot(incoming);
  }, [
    controlledLevels,
    controlledHsl,
    levels,
    hsl,
    cleanupWindowFallback,
    cancelNumericEditAndBlur,
  ]);

  const dragControllerRef = useRef<ReturnType<typeof createLevelsDragController> | null>(null);
  if (!dragControllerRef.current) {
    dragControllerRef.current = createLevelsDragController({
      onDraft: (channel, spec) => {
        setDraftLevelsSpec(spec ? { channel, spec } : null);
      },
      onCommit: (channel, spec) => {
        if (disabledRef.current) return;
        const current = latestLevelsRef.current;
        if (areLevelsChannelsEqual(spec, current[channel])) return;
        const next: LevelsState = {
          ...current,
          [channel]: spec,
        };
        const prevSnap: LevelsHslSnapshot = { levels: current, hsl: latestHslRef.current };
        const nextSnap: LevelsHslSnapshot = { levels: next, hsl: latestHslRef.current };
        setHistory((h) => recordLevelsHslHistory(h, prevSnap, nextSnap));
        if (abViewRef.current === "a") {
          abViewRef.current = "b";
          setAbView("b");
        }
        lastEmittedRef.current = cloneLevelsHslSnapshot(nextSnap);
        latestLevelsRef.current = next;
        if (!latestControlledLevelsRef.current) {
          setLocalLevels(next);
        }
        latestOnLevelsChangeRef.current?.(next);
      },
      onRelease: (track, pointerId, captured) => {
        activeInputDragRef.current = null;
        cleanupWindowFallback();
        if (captured) {
          const target = track === "input" ? inputTrackRef.current : outputTrackRef.current;
          releasePointerCaptureSafely(target, pointerId);
        }
      },
    });
  }

  const isNumericEditing = numericDraft !== null;
  // Register LIFO modal Escape preemption while a numeric input holds focus/draft
  useEffect(() => {
    if (disabled || !isNumericEditing) return;
    return attachActiveDragAbortListeners({
      onCancel: () => {
        cancelNumericEditAndBlur();
      },
    });
  }, [disabled, isNumericEditing, cancelNumericEditAndBlur]);

  const auxInputVisible =
    focusedAuxInput === "jsonText"
      ? recipesOpen && shareOpen
      : focusedAuxInput !== null
        ? recipesOpen
        : false;

  useEffect(() => {
    if (focusedAuxInput && !auxInputVisible) {
      setFocusedAuxInput(null);
    }
  }, [focusedAuxInput, auxInputVisible]);

  const focusedAuxHasText =
    focusedAuxInput === "recipeName"
      ? recipeName.length > 0
      : focusedAuxInput === "recipeMemo"
        ? recipeMemo.length > 0
        : focusedAuxInput === "recipeSearch"
          ? recipeQuery.length > 0
          : focusedAuxInput === "jsonText"
            ? jsonText.length > 0
            : false;

  useEffect(() => {
    if (disabled || !focusedAuxInput || !auxInputVisible || !focusedAuxHasText) return;
    return registerModalEscapeHandler(() => {
      if (focusedAuxInput === "recipeName") {
        recipeNameRef.current = "";
        setRecipeName("");
      } else if (focusedAuxInput === "recipeMemo") {
        recipeMemoRef.current = "";
        setRecipeMemo("");
      } else if (focusedAuxInput === "recipeSearch") {
        setRecipeQuery("");
      } else if (focusedAuxInput === "jsonText") {
        setJsonText("");
      }
      return true;
    });
  }, [disabled, focusedAuxInput, auxInputVisible, focusedAuxHasText]);

  useEffect(() => {
    if (!disabled) return;
    asyncGenRef.current += 1;
    importBusyRef.current = false;
    setImportBusy(false);
    exportBusyRef.current = false;
    setExportBusy(false);
    cleanupWindowFallback();
    dragControllerRef.current?.dispose();
    cancelNumericEditAndBlur();
    setFocusedAuxInput(null);
  }, [disabled, cleanupWindowFallback, cancelNumericEditAndBlur]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      asyncGenRef.current += 1;
      cleanupWindowFallback();
      dragControllerRef.current?.dispose();
      clearPendingRevokeTimers();
    };
  }, [cleanupWindowFallback, clearPendingRevokeTimers]);

  const committedChannelSpec = normalizeLevelsChannel(levels[activeLevelsChannel]);
  const activeChannelSpec =
    draftLevelsSpec && draftLevelsSpec.channel === activeLevelsChannel
      ? draftLevelsSpec.spec
      : committedChannelSpec;
  const activeChannelMeta =
    LEVELS_CHANNELS.find((ch) => ch.id === activeLevelsChannel) ?? LEVELS_CHANNELS[0];
  const activeBandMeta =
    HSL_COLOR_BANDS.find((band) => band.id === activeHslBand) ?? HSL_COLOR_BANDS[0];
  const activeBandValues = hsl[activeHslBand];

  const updateCurrentLevelsChannel = (patch: Partial<LevelsChannelSpec>) => {
    if (disabledRef.current) return;
    const ch = activeChannelRef.current;
    const currentLevels = latestLevelsRef.current;
    const currentSpec = normalizeLevelsChannel(currentLevels[ch]);
    const nextChannel = normalizeLevelsChannel({
      ...currentSpec,
      ...patch,
    });
    if (areLevelsChannelsEqual(nextChannel, currentSpec)) return;
    commitLevels({
      ...currentLevels,
      [ch]: nextChannel,
    });
  };

  const histogramPath = useMemo(
    () => buildLevelsHistogramPath(histogram, activeLevelsChannel, 256, 84),
    [histogram, activeLevelsChannel],
  );

  const levelsNeutral = isLevelsStateNeutral(levels);
  const activeChannelNeutral = isLevelsChannelNeutral(committedChannelSpec);
  const hslNeutral = isHslMixerNeutral(hsl);
  const activeBandNeutral = isHslBandNeutral(activeBandValues);

  // Compute interactive SVG marker coordinates in 0..256 viewBox
  const inputBlackX = activeChannelSpec.inputBlack;
  const inputWhiteX = activeChannelSpec.inputWhite;
  const midtoneRatio = gammaToMidtoneRatio(activeChannelSpec.gamma);
  const gammaX = Number((inputBlackX + (inputWhiteX - inputBlackX) * midtoneRatio).toFixed(2));
  const outputBlackX = activeChannelSpec.outputBlack;
  const outputWhiteX = activeChannelSpec.outputWhite;

  const clientXTo255 = (clientX: number, svg: SVGSVGElement | null): number => {
    if (!svg) return 0;
    const rect = svg.getBoundingClientRect();
    const ratio = clamp01((clientX - rect.left) / Math.max(1, rect.width));
    return ratio * 255;
  };

  const valueFromClientX = (
    track: LevelsDragTrack,
    handle: LevelsDragHandle,
    clientX: number,
    refSpec: LevelsChannelSpec,
  ): number => {
    const svg = track === "input" ? inputTrackRef.current : outputTrackRef.current;
    const pos = clientXTo255(clientX, svg);
    if (handle === "gamma") {
      const span = Math.max(MIN_INPUT_GAP, refSpec.inputWhite - refSpec.inputBlack);
      const ratio = clamp((pos - refSpec.inputBlack) / span, 0.05, 0.95);
      return midtoneRatioToGamma(ratio);
    }
    return pos;
  };

  const attachWindowFallback = (
    track: LevelsDragTrack,
    handle: LevelsDragHandle,
    pointerId: number,
    refSpec: LevelsChannelSpec,
    captured: boolean,
  ) => {
    cleanupWindowFallback();
    if (typeof window === "undefined") return;
    const ctrl = dragControllerRef.current;
    if (!ctrl) return;
    const onWinMove = (ev: PointerEvent) => {
      if (!matchesActivePointerId(pointerId, ev.pointerId)) return;
      ctrl.update(track, ev.pointerId, valueFromClientX(track, handle, ev.clientX, refSpec));
    };
    const onWinUp = (ev: PointerEvent) => {
      if (!matchesActivePointerId(pointerId, ev.pointerId)) return;
      ctrl.end(track, ev.pointerId);
    };
    const onWinCancel = (ev: PointerEvent) => {
      if (!matchesActivePointerId(pointerId, ev.pointerId)) return;
      ctrl.cancel(track, ev.pointerId);
    };
    if (!captured) {
      window.addEventListener("pointermove", onWinMove);
    }
    window.addEventListener("pointerup", onWinUp);
    window.addEventListener("pointercancel", onWinCancel);
    windowFallbackCleanupRef.current = () => {
      if (!captured) {
        window.removeEventListener("pointermove", onWinMove);
      }
      window.removeEventListener("pointerup", onWinUp);
      window.removeEventListener("pointercancel", onWinCancel);
    };
  };

  const handleInputSvgPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (disabled || e.button !== 0) return;
    const ctrl = dragControllerRef.current;
    if (!ctrl || ctrl.isDragging()) return;
    cancelNumericEditAndBlur();
    const targetHandle = (e.target as Element | null)?.getAttribute(
      "data-levels-handle",
    ) as LevelsDragHandle | null;
    let chosen: LevelsDragHandle;
    if (
      targetHandle === "input-black" ||
      targetHandle === "gamma" ||
      targetHandle === "input-white"
    ) {
      chosen = targetHandle;
    } else {
      const pos = clientXTo255(e.clientX, inputTrackRef.current);
      const dBlack = Math.abs(pos - inputBlackX);
      const dGamma = Math.abs(pos - gammaX);
      const dWhite = Math.abs(pos - inputWhiteX);
      chosen =
        dBlack <= dGamma && dBlack <= dWhite
          ? "input-black"
          : dWhite <= dGamma
            ? "input-white"
            : "gamma";
    }
    const frozenSpec = normalizeLevelsChannel(committedChannelSpec);
    const initialValue = valueFromClientX("input", chosen, e.clientX, frozenSpec);
    activeInputDragRef.current = { handle: chosen, startSpec: frozenSpec };
    if (
      !ctrl.start(
        "input",
        chosen,
        activeLevelsChannel,
        e.pointerId,
        frozenSpec,
        initialValue,
        e.button,
        false,
      )
    ) {
      activeInputDragRef.current = null;
      return;
    }
    const captured = trySetPointerCapture(e.currentTarget, e.pointerId);
    ctrl.setCaptured("input", e.pointerId, captured);
    attachWindowFallback("input", chosen, e.pointerId, frozenSpec, captured);
  };

  const handleInputSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const inputDrag = activeInputDragRef.current;
    if (disabled || !inputDrag || dragControllerRef.current?.activeTrack() !== "input") return;
    dragControllerRef.current.update(
      "input",
      e.pointerId,
      valueFromClientX("input", inputDrag.handle, e.clientX, inputDrag.startSpec),
    );
  };

  const handleOutputSvgPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (disabled || e.button !== 0) return;
    const ctrl = dragControllerRef.current;
    if (!ctrl || ctrl.isDragging()) return;
    cancelNumericEditAndBlur();
    const targetHandle = (e.target as Element | null)?.getAttribute(
      "data-levels-handle",
    ) as LevelsDragHandle | null;
    let chosen: LevelsDragHandle;
    if (targetHandle === "output-black" || targetHandle === "output-white") {
      chosen = targetHandle;
    } else {
      const pos = clientXTo255(e.clientX, outputTrackRef.current);
      chosen =
        Math.abs(pos - outputBlackX) <= Math.abs(pos - outputWhiteX)
          ? "output-black"
          : "output-white";
    }
    const frozenSpec = normalizeLevelsChannel(committedChannelSpec);
    const initialValue = valueFromClientX("output", chosen, e.clientX, frozenSpec);
    if (
      !ctrl.start(
        "output",
        chosen,
        activeLevelsChannel,
        e.pointerId,
        frozenSpec,
        initialValue,
        e.button,
        false,
      )
    ) {
      return;
    }
    const captured = trySetPointerCapture(e.currentTarget, e.pointerId);
    ctrl.setCaptured("output", e.pointerId, captured);
    attachWindowFallback("output", chosen, e.pointerId, frozenSpec, captured);
  };

  const handleOutputSvgPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (disabled || dragControllerRef.current?.activeTrack() !== "output") return;
    const pos = clientXTo255(e.clientX, outputTrackRef.current);
    dragControllerRef.current?.update("output", e.pointerId, pos);
  };

  const handleSvgPointerUp = (track: LevelsDragTrack, e: ReactPointerEvent<SVGSVGElement>) => {
    dragControllerRef.current?.end(track, e.pointerId);
  };

  const handleSvgPointerCancel = (track: LevelsDragTrack, e: ReactPointerEvent<SVGSVGElement>) => {
    dragControllerRef.current?.cancel(track, e.pointerId);
  };

  const handleLevelsHandleKeyDown = (
    e: ReactKeyboardEvent<SVGPolygonElement>,
    handle: LevelsDragHandle,
  ) => {
    if (disabledRef.current || isImeComposingKeyEvent(e)) return;
    const delta = e.shiftKey ? 10 : 1;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const dir = e.key === "ArrowRight" ? 1 : -1;
    const currentSpec = normalizeLevelsChannel(latestLevelsRef.current[activeChannelRef.current]);
    if (handle === "input-black") {
      updateCurrentLevelsChannel({ inputBlack: currentSpec.inputBlack + dir * delta });
    } else if (handle === "input-white") {
      updateCurrentLevelsChannel({ inputWhite: currentSpec.inputWhite + dir * delta });
    } else if (handle === "gamma") {
      const step = e.shiftKey ? 0.1 : 0.02;
      updateCurrentLevelsChannel({ gamma: currentSpec.gamma - dir * step });
    } else if (handle === "output-black") {
      updateCurrentLevelsChannel({ outputBlack: currentSpec.outputBlack + dir * delta });
    } else if (handle === "output-white") {
      updateCurrentLevelsChannel({ outputWhite: currentSpec.outputWhite + dir * delta });
    }
  };

  const switchLevelsChannel = (nextChannel: LevelsChannelId) => {
    if (nextChannel === activeChannelRef.current) return;
    dragControllerRef.current?.cancel();
    // Invalidate any pending numeric draft BEFORE late blur fires so old channel never cross-commits
    cancelNumericEditAndBlur();
    activeChannelRef.current = nextChannel;
    setActiveLevelsChannel(nextChannel);
  };

  const beginNumericEdit = (field: LevelsNumericField, inputEl: HTMLInputElement | null) => {
    if (disabledRef.current) return;
    activeNumericInputRef.current = inputEl;
    const ch = activeChannelRef.current;
    const startValue = normalizeLevelsChannel(latestLevelsRef.current[ch])[field];
    numericEditSettledRef.current = false;
    const nextDraft: NumericDraftState = {
      field,
      channel: ch,
      startValue,
      text: String(startValue),
    };
    numericDraftRef.current = nextDraft;
    setNumericDraft(nextDraft);
  };

  const commitNumericEdit = (field: LevelsNumericField) => {
    const draft = numericDraftRef.current;
    if (!draft || draft.field !== field || numericEditSettledRef.current) return;
    numericEditSettledRef.current = true;
    numericDraftRef.current = null;
    setNumericDraft(null);
    if (disabledRef.current) return;
    // Guard against cross-channel late blur commit
    if (draft.channel !== activeChannelRef.current) return;
    const trimmed = draft.text.trim();
    if (trimmed.length === 0) {
      clearNumericAlertIfActive();
      return;
    }
    const currentChannel = normalizeLevelsChannel(latestLevelsRef.current[draft.channel]);
    const parsed = parseLevelsNumericDraft(field, draft.text, currentChannel);
    if (parsed === null) {
      numericAlertActiveRef.current = true;
      setFeedback({
        tone: "error",
        message:
          field === "gamma"
            ? "ガンマは 0.1〜9.99 の正の数値を入力してください（元の値に戻しました）"
            : "0 以上の正しい数値を入力してください（元の値に戻しました）",
      });
      return;
    }
    clearNumericAlertIfActive();
    if (Math.abs(parsed - draft.startValue) < 1e-6) return;
    const nextChannel = normalizeLevelsChannel({
      ...currentChannel,
      [field]: parsed,
    });
    if (areLevelsChannelsEqual(nextChannel, currentChannel)) return;
    commitLevels({
      ...latestLevelsRef.current,
      [draft.channel]: nextChannel,
    });
  };

  const getNumericInputValue = (field: LevelsNumericField): string => {
    if (
      numericDraft &&
      numericDraft.field === field &&
      numericDraft.channel === activeLevelsChannel
    ) {
      return numericDraft.text;
    }
    return String(activeChannelSpec[field]);
  };

  const buildNumericInputProps = (field: LevelsNumericField) => ({
    type: "text" as const,
    inputMode: "decimal" as const,
    disabled,
    value: getNumericInputValue(field),
    onFocus: (e: React.FocusEvent<HTMLInputElement>) => beginNumericEdit(field, e.currentTarget),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      if (disabledRef.current) return;
      const text = e.target.value;
      const ch = activeChannelRef.current;
      const prev = numericDraftRef.current;
      const base =
        prev && prev.field === field && prev.channel === ch
          ? prev
          : {
              field,
              channel: ch,
              startValue: normalizeLevelsChannel(latestLevelsRef.current[ch])[field],
              text: String(normalizeLevelsChannel(latestLevelsRef.current[ch])[field]),
            };
      numericEditSettledRef.current = false;
      const next: NumericDraftState = { ...base, text };
      numericDraftRef.current = next;
      setNumericDraft(next);
    },
    onBlur: (e: React.FocusEvent<HTMLInputElement>) => {
      if (activeNumericInputRef.current === e.currentTarget) {
        activeNumericInputRef.current = null;
      }
      commitNumericEdit(field);
    },
    onKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => {
      e.stopPropagation();
      if (disabledRef.current || isImeComposingKeyEvent(e)) return;
      if (e.key === "Enter") {
        if (e.repeat || e.nativeEvent?.repeat) return;
        e.preventDefault();
        commitNumericEdit(field);
        e.currentTarget.blur();
      } else if (e.key === "Escape") {
        if (e.repeat || e.nativeEvent?.repeat) return;
        e.preventDefault();
        cancelNumericEdit();
        e.currentTarget.blur();
      }
    },
  });

  const handleAutoLevels = () => {
    if (disabledRef.current || !histogram) return;
    dragControllerRef.current?.cancel();
    cancelNumericEditAndBlur();
    const next = applyAutoLevelsToState(
      latestLevelsRef.current,
      histogram,
      activeChannelRef.current,
    );
    commitLevels(next);
  };

  const handleResetCurrentLevelsChannel = () => {
    if (disabledRef.current) return;
    dragControllerRef.current?.cancel();
    cancelNumericEditAndBlur();
    const next = {
      ...latestLevelsRef.current,
      [activeChannelRef.current]: createDefaultLevelsChannel(),
    };
    commitLevels(next);
  };

  const handleResetAllLevels = () => {
    if (disabledRef.current) return;
    dragControllerRef.current?.cancel();
    cancelNumericEditAndBlur();
    commitLevels(createDefaultLevelsState());
  };

  // Preview before/after swatch for the active HSL band
  const previewBaseRgb: [number, number, number] = useMemo(() => {
    if (activeBandMeta.centerHueDeg === null) {
      return hslToRgb(24, 0.72, 0.54);
    }
    return hslToRgb(activeBandMeta.centerHueDeg, 0.78, 0.52);
  }, [activeBandMeta.centerHueDeg]);

  const previewAfterHex = useMemo(
    () => formatRgbHex(applyHslMixerToRgb(previewBaseRgb, hsl)),
    [previewBaseRgb, hsl],
  );
  const previewBeforeHex = useMemo(() => formatRgbHex(previewBaseRgb), [previewBaseRgb]);

  const currentSnapshot: LevelsHslSnapshot = useMemo(() => ({ levels, hsl }), [levels, hsl]);
  const abDiffCount = useMemo(() => {
    if (!snapshotA) return 0;
    const compareTarget = abView === "a" ? (snapshotB ?? currentSnapshot) : currentSnapshot;
    return countLevelsHslDiffItems(snapshotA, compareTarget);
  }, [abView, currentSnapshot, snapshotA, snapshotB]);
  const favoriteSet = useMemo(() => new Set(recipeState.favoriteIds), [recipeState.favoriteIds]);
  const favoriteCount = useMemo(
    () => countActivePhotoLevelsHslFavorites(recipeState),
    [recipeState],
  );
  const visibleRecipes = useMemo(
    () => filterAndSortPhotoLevelsHslRecipes(recipeState, recipeQuery, favoritesOnly),
    [recipeState, recipeQuery, favoritesOnly],
  );

  const persistRecipes = (next: PhotoLevelsHslRecipeState) => {
    recipeStateRef.current = next;
    setRecipeState(next);
    savePhotoLevelsHslRecipeState(next, recipeStorage);
  };

  const getCurrentSnapshotFromRefs = (): LevelsHslSnapshot => ({
    levels: latestLevelsRef.current,
    hsl: latestHslRef.current,
  });

  const handleUndo = () => {
    if (disabledRef.current || history.past.length === 0) return;
    dragControllerRef.current?.cancel();
    cancelNumericEditAndBlur();
    const res = undoLevelsHslHistory(history, getCurrentSnapshotFromRefs());
    if (!res.snapshot) return;
    setHistory(res.history);
    applySnapshotDirectly(res.snapshot, false);
    numericAlertActiveRef.current = false;
    setFeedback({ tone: "ok", message: "直前のレベル・HSL 設定へ戻しました" });
  };

  const handleRedo = () => {
    if (disabledRef.current || history.future.length === 0) return;
    dragControllerRef.current?.cancel();
    cancelNumericEditAndBlur();
    const res = redoLevelsHslHistory(history, getCurrentSnapshotFromRefs());
    if (!res.snapshot) return;
    setHistory(res.history);
    applySnapshotDirectly(res.snapshot, false);
    numericAlertActiveRef.current = false;
    setFeedback({ tone: "ok", message: "レベル・HSL 設定をやり直しました" });
  };

  const handleCopyAll = () => {
    if (disabledRef.current) return;
    cancelNumericEditAndBlur();
    copyLevelsHslToClipboard(getCurrentSnapshotFromRefs());
    numericAlertActiveRef.current = false;
    setFeedback({ tone: "ok", message: "レベル・HSL 設定一式をコピーしました" });
  };

  const handlePasteAll = () => {
    if (disabledRef.current) return;
    dragControllerRef.current?.cancel();
    cancelNumericEditAndBlur();
    const copied = getLevelsHslClipboard();
    if (!copied) {
      numericAlertActiveRef.current = false;
      setFeedback({ tone: "warn", message: "先に設定一式をコピーしてください" });
      return;
    }
    applySnapshotDirectly(copied, true);
    numericAlertActiveRef.current = false;
    setFeedback({ tone: "ok", message: "コピーしたレベル・HSL 設定を貼り付けました" });
  };

  const handleStoreSnapshotA = () => {
    if (disabledRef.current) return;
    cancelNumericEditAndBlur();
    setSnapshotA(cloneLevelsHslSnapshot(getCurrentSnapshotFromRefs()));
    setSnapshotB(null);
    abViewRef.current = "b";
    setAbView("b");
    numericAlertActiveRef.current = false;
    setFeedback({ tone: "ok", message: "現在の設定を比較基準（案A）として記憶しました" });
  };

  const handleToggleAB = () => {
    if (disabledRef.current || !snapshotA) return;
    dragControllerRef.current?.cancel();
    cancelNumericEditAndBlur();
    const freshSnap = getCurrentSnapshotFromRefs();
    if (abViewRef.current === "a") {
      const targetB = snapshotB ?? freshSnap;
      abViewRef.current = "b";
      setAbView("b");
      applySnapshotDirectly(targetB, false);
      numericAlertActiveRef.current = false;
      setFeedback({ tone: "ok", message: "追い込み後（案B）へ切り替えました" });
    } else {
      setSnapshotB(cloneLevelsHslSnapshot(freshSnap));
      abViewRef.current = "a";
      setAbView("a");
      applySnapshotDirectly(snapshotA, false);
      numericAlertActiveRef.current = false;
      setFeedback({ tone: "ok", message: "比較基準（案A）へ切り替えました" });
    }
  };

  const handleSaveRecipe = () => {
    if (disabledRef.current) return;
    cancelNumericEditAndBlur();
    const freshSnap = getCurrentSnapshotFromRefs();
    const res = savePhotoLevelsHslRecipe(recipeStateRef.current, {
      name: recipeNameRef.current,
      memo: recipeMemoRef.current,
      levels: freshSnap.levels,
      hsl: freshSnap.hsl,
    });
    if (!res.ok) {
      numericAlertActiveRef.current = false;
      setFeedback({ tone: "error", message: res.error });
      return;
    }
    persistRecipes(res.state);
    recipeNameRef.current = "";
    recipeMemoRef.current = "";
    setRecipeName("");
    setRecipeMemo("");
    numericAlertActiveRef.current = false;
    setFeedback({ tone: "ok", message: `レシピ「${res.recipe.name}」を保存しました` });
  };

  const handleApplyRecipe = (recipe: PhotoLevelsHslRecipe) => {
    if (disabledRef.current) return;
    dragControllerRef.current?.cancel();
    cancelNumericEditAndBlur();
    applySnapshotDirectly({ levels: recipe.levels, hsl: recipe.hsl }, true);
    numericAlertActiveRef.current = false;
    setFeedback({ tone: "ok", message: `レシピ「${recipe.name}」を適用しました` });
  };

  const handleDeleteRecipe = (recipe: PhotoLevelsHslRecipe) => {
    if (disabledRef.current) return;
    persistRecipes(deletePhotoLevelsHslRecipe(recipeStateRef.current, recipe.id));
    numericAlertActiveRef.current = false;
    setFeedback({ tone: "ok", message: `レシピ「${recipe.name}」を削除しました` });
  };

  const handleToggleFavorite = (recipeId: string) => {
    if (disabledRef.current) return;
    persistRecipes(togglePhotoLevelsHslFavorite(recipeStateRef.current, recipeId));
  };

  const handleExportJson = async () => {
    if (disabledRef.current || exportBusyRef.current) return;
    const res = exportPhotoLevelsHslPackJson(recipeStateRef.current.recipes);
    if (!res.ok) {
      numericAlertActiveRef.current = false;
      setFeedback({ tone: "warn", message: res.error });
      return;
    }
    exportBusyRef.current = true;
    setExportBusy(true);
    const reqGen = asyncGenRef.current;
    setJsonText(res.json);
    setShareOpen(true);
    let copied = false;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(res.json);
        copied = true;
      }
    } catch {
      copied = false;
    } finally {
      if (mountedRef.current && asyncGenRef.current === reqGen) {
        exportBusyRef.current = false;
        setExportBusy(false);
      }
    }
    if (!mountedRef.current || asyncGenRef.current !== reqGen || disabledRef.current) return;
    numericAlertActiveRef.current = false;
    if (copied) {
      setFeedback({ tone: "ok", message: `自作レシピ ${res.count}件の JSON を書き出しました` });
    } else {
      setFeedback({
        tone: "warn",
        message: `自作レシピ ${res.count}件の JSON を表示しました（自動コピーに失敗したため手動でコピーしてください）`,
      });
    }
  };

  const handleDownloadJson = () => {
    if (disabledRef.current) return;
    const res = exportPhotoLevelsHslPackJson(recipeStateRef.current.recipes);
    if (!res.ok) {
      numericAlertActiveRef.current = false;
      setFeedback({ tone: "warn", message: res.error });
      return;
    }
    setJsonText(res.json);
    let objectUrl: string | null = null;
    try {
      const blob = new Blob([res.json], { type: "application/json;charset=utf-8" });
      objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = "photo-levels-hsl-recipes.json";
      anchor.click();
      const urlToRevoke = objectUrl;
      const timer = setTimeout(() => {
        revokeTimersRef.current.delete(timer);
        try {
          URL.revokeObjectURL(urlToRevoke);
        } catch {
          // Ignore revoke errors after download delay.
        }
      }, 1000);
      revokeTimersRef.current.set(timer, urlToRevoke);
      numericAlertActiveRef.current = false;
      setFeedback({ tone: "ok", message: `自作レシピ ${res.count}件をファイル保存しました` });
    } catch {
      if (objectUrl) {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // Ignore cleanup errors.
        }
      }
      numericAlertActiveRef.current = false;
      setFeedback({ tone: "error", message: "JSON ファイルの保存に失敗しました" });
    }
  };

  const handleImportJson = (raw: string) => {
    if (disabledRef.current || importBusyRef.current) return;
    const res = importPhotoLevelsHslPackJson(recipeStateRef.current, raw, duplicateModeRef.current);
    if (!res.ok) {
      numericAlertActiveRef.current = false;
      setFeedback({ tone: "error", message: res.error ?? "取り込みに失敗しました" });
      return;
    }
    persistRecipes(res.state);
    numericAlertActiveRef.current = false;
    setFeedback({
      tone: res.rejected > 0 ? "warn" : "ok",
      message: `取込完了: 追加 ${res.added} / 上書 ${res.overwritten} / 省略 ${res.skipped} / 除外 ${res.rejected}`,
    });
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.currentTarget;
    const file = inputEl.files?.[0];
    inputEl.value = "";
    if (disabledRef.current || !file || importBusyRef.current) return;
    importBusyRef.current = true;
    setImportBusy(true);
    const reqGen = asyncGenRef.current;
    try {
      const content = await readTextFileSafely(file);
      if (!mountedRef.current || asyncGenRef.current !== reqGen || disabledRef.current) return;
      setJsonText(content);
      const res = importPhotoLevelsHslPackJson(
        recipeStateRef.current,
        content,
        duplicateModeRef.current,
      );
      if (!res.ok) {
        numericAlertActiveRef.current = false;
        setFeedback({ tone: "error", message: res.error ?? "取り込みに失敗しました" });
        return;
      }
      persistRecipes(res.state);
      numericAlertActiveRef.current = false;
      setFeedback({
        tone: res.rejected > 0 ? "warn" : "ok",
        message: `取込完了: 追加 ${res.added} / 上書 ${res.overwritten} / 省略 ${res.skipped} / 除外 ${res.rejected}`,
      });
    } catch {
      if (!mountedRef.current || asyncGenRef.current !== reqGen || disabledRef.current) return;
      numericAlertActiveRef.current = false;
      setFeedback({ tone: "error", message: "ファイルの読み込みに失敗しました" });
    } finally {
      if (mountedRef.current && asyncGenRef.current === reqGen) {
        importBusyRef.current = false;
        setImportBusy(false);
      }
    }
  };

  return (
    <div data-testid="photo-levels-hsl-panel" className="space-y-3 px-2.5 py-2">
      {/* Compact Operations Bar: Copy/Paste + A/B Snapshot Compare + Undo/Redo */}
      <div
        data-testid="levels-hsl-ops-bar"
        className="space-y-1 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex flex-wrap items-center gap-1">
            <button
              type="button"
              disabled={disabled}
              data-testid="levels-hsl-copy-btn"
              onClick={handleCopyAll}
              className={`flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${LH_DISABLED_BTN_CLASS}`}
            >
              <ClipboardCopy className="h-3 w-3 shrink-0" />
              <span>コピー</span>
            </button>
            <button
              type="button"
              disabled={disabled || !hasClipboard}
              data-testid="levels-hsl-paste-btn"
              onClick={handlePasteAll}
              className={`flex h-[22px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${LH_DISABLED_BTN_CLASS}`}
            >
              <ClipboardPaste className="h-3 w-3 shrink-0" />
              <span>貼付</span>
            </button>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={disabled || history.past.length === 0}
              data-testid="levels-hsl-undo-btn"
              aria-label="レベル・HSL変更を元に戻す"
              title={`元に戻す（${history.past.length}件）`}
              onClick={handleUndo}
              className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${LH_DISABLED_BTN_CLASS}`}
            >
              <Undo2 className="h-3 w-3" />
            </button>
            <button
              type="button"
              disabled={disabled || history.future.length === 0}
              data-testid="levels-hsl-redo-btn"
              aria-label="レベル・HSL変更をやり直す"
              title={`やり直す（${history.future.length}件）`}
              onClick={handleRedo}
              className={`flex h-[22px] w-[22px] items-center justify-center rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${LH_DISABLED_BTN_CLASS}`}
            >
              <Redo2 className="h-3 w-3" />
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            data-testid="levels-hsl-store-a-btn"
            onClick={handleStoreSnapshotA}
            className={`flex h-[20px] items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${LH_DISABLED_BTN_CLASS}`}
          >
            <span>案A記憶</span>
          </button>
          <button
            type="button"
            disabled={disabled || !snapshotA}
            data-testid="levels-hsl-toggle-ab-btn"
            aria-pressed={abView === "a"}
            onClick={handleToggleAB}
            className={`flex h-[20px] items-center gap-1 rounded-[2px] border px-1.5 text-[10px] font-medium ${LH_DISABLED_BTN_CLASS} ${
              abView === "a"
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span>{abView === "a" ? "案A表示中" : "A↔B比較"}</span>
          </button>
          {snapshotA && (
            <span
              data-testid="levels-hsl-ab-diff"
              className="rounded-[2px] border border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] px-1.5 py-0 text-[10px] font-medium text-[var(--tone-blue-fg)] tabular-nums"
            >
              差分 {abDiffCount}項目
            </span>
          )}
        </div>
        {feedback && (
          <div
            role={feedback.tone === "ok" ? "status" : "alert"}
            aria-live={feedback.tone === "ok" ? "polite" : "assertive"}
            data-testid="levels-hsl-feedback"
            className={`rounded-[2px] border px-1.5 py-1 text-[10px] leading-snug ${LH_FEEDBACK_TONE_CLASS[feedback.tone]}`}
          >
            {feedback.message}
          </div>
        )}
      </div>

      {/* =================================================================== */}
      {/* Section 1: Levels (レベル補正)                                        */}
      {/* =================================================================== */}
      <section
        data-testid="photo-levels-section"
        aria-label="レベル補正"
        className="space-y-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
            <span className="text-[11px] font-semibold tracking-[0.03em] text-[var(--text-primary)]">
              レベル補正
            </span>
            <span className="text-[10px] text-[var(--text-muted)]">Levels</span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={disabled}
              data-testid="levels-auto-btn"
              onClick={handleAutoLevels}
              title="ヒストグラムの黒点・白点から自動レベル補正を適用"
              className="flex min-h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <Sparkles className="h-2.5 w-2.5 text-[var(--accent-focus)]" />
              <span>自動レベル補正</span>
            </button>
            <button
              type="button"
              disabled={disabled || levelsNeutral}
              data-testid="levels-reset-all-btn"
              onClick={handleResetAllLevels}
              title="全チャンネルのレベル補正をリセット"
              aria-label="レベル補正を全リセット"
              className="flex h-[20px] items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1 text-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <RotateCcw className="h-2.5 w-2.5" />
            </button>
          </div>
        </div>

        {/* Black / Neutral-Gray / White Point Tone Eyedroppers */}
        <fieldset
          data-testid="levels-tone-eyedropper-bar"
          aria-label="レベル黒点・中間灰・白点スポイト"
          className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
        >
          {TONE_EYEDROPPER_OPTIONS.map((opt) => {
            const isArmed = compareEyedropperState.activeEyedropper === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={disabled}
                data-testid={`levels-eyedropper-${opt.id}`}
                data-armed={isArmed ? "true" : "false"}
                aria-pressed={isArmed}
                title={opt.title}
                onClick={() => {
                  if (disabledRef.current) return;
                  photoCompareEyedropperActions.armEyedropper(opt.id);
                }}
                className={`flex h-[20px] flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] border px-1 text-[10px] font-medium transition-colors disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100 ${
                  isArmed
                    ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)] ring-1 ring-inset ring-[var(--tone-cyan-border)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-2 shrink-0 rounded-[1px] border border-[var(--border-default)]"
                  style={{ backgroundColor: opt.swatchHex }}
                />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </fieldset>

        {/* Channel Selector Tabs [RGB / R / G / B] */}
        <div className="flex items-center justify-between gap-1">
          <div
            role="tablist"
            aria-label="レベル補正チャンネル"
            className="flex items-center gap-0.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-0.5"
          >
            {LEVELS_CHANNELS.map((ch) => {
              const active = activeLevelsChannel === ch.id;
              const modified = !isLevelsChannelNeutral(levels[ch.id]);
              return (
                <button
                  key={ch.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-levels-channel={ch.id}
                  onClick={() => switchLevelsChannel(ch.id)}
                  className={`relative flex h-[20px] min-w-[32px] items-center justify-center rounded-[2px] px-1.5 text-[10px] font-semibold transition-colors ${
                    active
                      ? "bg-[var(--bg-active)] text-[var(--text-primary)] ring-1 ring-inset ring-[var(--accent-focus)]"
                      : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  <span className={active ? ACTIVE_CHANNEL_TEXT_CLASS[ch.id] : undefined}>
                    {ch.label}
                  </span>
                  {modified && (
                    <span
                      aria-hidden="true"
                      className={`ml-0.5 inline-block h-1 w-1 rounded-full ${CHANNEL_DOT_BG_CLASS[ch.id]}`}
                    />
                  )}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={disabled || activeChannelNeutral}
            onClick={handleResetCurrentLevelsChannel}
            className="text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
          >
            {activeChannelMeta.label} 初期化
          </button>
        </div>

        {/* Histogram Backdrop SVG + Draggable Input Black / Gamma / White Sliders */}
        <div className="overflow-hidden rounded-[2px] border border-[var(--border-default)] bg-[var(--meter-well-bg)] p-1">
          <svg
            ref={inputTrackRef}
            viewBox="0 0 256 104"
            role="img"
            aria-label={`レベル補正ヒストグラム (${activeChannelMeta.label} チャンネル)`}
            data-testid="levels-histogram-svg"
            data-disabled={disabled ? "true" : undefined}
            onPointerDown={handleInputSvgPointerDown}
            onPointerMove={handleInputSvgPointerMove}
            onPointerUp={(e) => handleSvgPointerUp("input", e)}
            onPointerCancel={(e) => handleSvgPointerCancel("input", e)}
            onLostPointerCapture={(e) => handleSvgPointerCancel("input", e)}
            className="block h-[96px] w-full touch-none select-none"
          >
            {/* Histogram Frame & Quarter Grid */}
            <rect
              x="0"
              y="0"
              width="256"
              height="84"
              fill="#16181c"
              stroke="#262a32"
              strokeWidth="1"
            />
            {[64, 128, 192].map((gx) => (
              <line key={gx} x1={gx} y1={0} x2={gx} y2={84} stroke="#242830" strokeWidth="1" />
            ))}

            {/* Clipped Shadow / Highlight Mask Regions */}
            {inputBlackX > 0 && (
              <rect x={0} y={0} width={inputBlackX} height={84} fill="rgba(10, 12, 16, 0.58)" />
            )}
            {inputWhiteX < 255 && (
              <rect
                x={inputWhiteX}
                y={0}
                width={256 - inputWhiteX}
                height={84}
                fill="rgba(235, 240, 250, 0.12)"
              />
            )}

            {/* Histogram Area Fill */}
            {histogramPath ? (
              <path
                data-testid="levels-histogram-path"
                d={histogramPath}
                fill={activeChannelMeta.fillRgba}
                stroke={activeChannelMeta.strokeHex}
                strokeWidth="1"
              />
            ) : (
              <text x="128" y="45" textAnchor="middle" fill="var(--canvas-hud-muted)" fontSize="10">
                ヒストグラム待機中
              </text>
            )}

            {/* Vertical Guide Lines for Black / Gamma / White */}
            <line
              x1={inputBlackX}
              y1={0}
              x2={inputBlackX}
              y2={84}
              stroke="#7e8696"
              strokeWidth="1"
              strokeDasharray="2 2"
            />
            <line
              x1={gammaX}
              y1={0}
              x2={gammaX}
              y2={84}
              stroke="#4b8df8"
              strokeWidth="1"
              strokeDasharray="2 2"
            />
            <line
              x1={inputWhiteX}
              y1={0}
              x2={inputWhiteX}
              y2={84}
              stroke="#e6e8ec"
              strokeWidth="1"
              strokeDasharray="2 2"
            />

            {/* Slider Track Baseline */}
            <line x1="0" y1="86" x2="256" y2="86" stroke="#303540" strokeWidth="1.5" />

            {/* Input Black Handle */}
            <polygon
              data-levels-handle="input-black"
              role="slider"
              tabIndex={disabled ? -1 : 0}
              aria-label="入力黒点"
              aria-valuemin={0}
              aria-valuemax={253}
              aria-valuenow={activeChannelSpec.inputBlack}
              points={`${inputBlackX},86 ${inputBlackX - 6},101 ${inputBlackX + 6},101`}
              fill="#1b1d22"
              stroke="#c4c9d4"
              strokeWidth="1.2"
              onKeyDown={(e) => handleLevelsHandleKeyDown(e, "input-black")}
              className="cursor-ew-resize outline-none"
            >
              <title>{`入力黒点: ${activeChannelSpec.inputBlack}`}</title>
            </polygon>

            {/* Midtone Gamma Handle */}
            <polygon
              data-levels-handle="gamma"
              role="slider"
              tabIndex={disabled ? -1 : 0}
              aria-label="中間調ガンマ"
              aria-valuemin={0.1}
              aria-valuemax={9.99}
              aria-valuenow={activeChannelSpec.gamma}
              points={`${gammaX},86 ${gammaX - 6},101 ${gammaX + 6},101`}
              fill="#7c8596"
              stroke="#e6e8ec"
              strokeWidth="1.2"
              onKeyDown={(e) => handleLevelsHandleKeyDown(e, "gamma")}
              className="cursor-ew-resize outline-none"
            >
              <title>{`中間調ガンマ: ${activeChannelSpec.gamma.toFixed(2)}`}</title>
            </polygon>

            {/* Input White Handle */}
            <polygon
              data-levels-handle="input-white"
              role="slider"
              tabIndex={disabled ? -1 : 0}
              aria-label="入力白点"
              aria-valuemin={2}
              aria-valuemax={255}
              aria-valuenow={activeChannelSpec.inputWhite}
              points={`${inputWhiteX},86 ${inputWhiteX - 6},101 ${inputWhiteX + 6},101`}
              fill="#f1f3f8"
              stroke="#2d313a"
              strokeWidth="1.2"
              onKeyDown={(e) => handleLevelsHandleKeyDown(e, "input-white")}
              className="cursor-ew-resize outline-none"
            >
              <title>{`入力白点: ${activeChannelSpec.inputWhite}`}</title>
            </polygon>
          </svg>
        </div>

        {/* Input Levels Numeric Readout & Direct Entry */}
        <div className="grid grid-cols-3 gap-1.5 text-[10px] tabular-nums">
          <label className="flex min-w-0 flex-col gap-0.5 text-[var(--text-muted)]">
            <span className="truncate text-[10px]">入力黒点</span>
            <input
              {...buildNumericInputProps("inputBlack")}
              aria-label="入力黒点数値"
              className={`h-[22px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-right text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${LH_DISABLED_BTN_CLASS}`}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-0.5 text-[var(--text-muted)]">
            <span className="truncate text-[10px]">ガンマ</span>
            <input
              {...buildNumericInputProps("gamma")}
              aria-label="中間調ガンマ数値"
              className={`h-[22px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-right text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${LH_DISABLED_BTN_CLASS}`}
            />
          </label>
          <label className="flex min-w-0 flex-col gap-0.5 text-[var(--text-muted)]">
            <span className="truncate text-[10px]">入力白点</span>
            <input
              {...buildNumericInputProps("inputWhite")}
              aria-label="入力白点数値"
              className={`h-[22px] w-full min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1.5 text-right text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${LH_DISABLED_BTN_CLASS}`}
            />
          </label>
        </div>

        {/* Output Levels Gradient Bar + Output Black / White Handles */}
        <div className="space-y-1 pt-0.5">
          <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] tabular-nums">
            <span>出力レベル</span>
            <span>
              {activeChannelSpec.outputBlack} 〜 {activeChannelSpec.outputWhite}
            </span>
          </div>

          <svg
            ref={outputTrackRef}
            viewBox="0 0 256 28"
            role="img"
            aria-label="出力レベルレンジ"
            data-testid="levels-output-svg"
            data-disabled={disabled ? "true" : undefined}
            onPointerDown={handleOutputSvgPointerDown}
            onPointerMove={handleOutputSvgPointerMove}
            onPointerUp={(e) => handleSvgPointerUp("output", e)}
            onPointerCancel={(e) => handleSvgPointerCancel("output", e)}
            onLostPointerCapture={(e) => handleSvgPointerCancel("output", e)}
            className="block h-[26px] w-full touch-none select-none"
          >
            <defs>
              <linearGradient id={outputGradId} x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#090a0c" />
                <stop offset="100%" stopColor="#f3f5f8" />
              </linearGradient>
            </defs>
            <rect
              x="0"
              y="2"
              width="256"
              height="10"
              rx="1"
              fill={`url(#${outputGradId})`}
              stroke="#323742"
              strokeWidth="1"
            />
            <polygon
              data-levels-handle="output-black"
              role="slider"
              tabIndex={disabled ? -1 : 0}
              aria-label="出力黒点"
              aria-valuemin={0}
              aria-valuemax={255}
              aria-valuenow={activeChannelSpec.outputBlack}
              points={`${outputBlackX},12 ${outputBlackX - 6},26 ${outputBlackX + 6},26`}
              fill="#1b1d22"
              stroke="#c4c9d4"
              strokeWidth="1.2"
              onKeyDown={(e) => handleLevelsHandleKeyDown(e, "output-black")}
              className="cursor-ew-resize outline-none"
            >
              <title>{`出力黒点: ${activeChannelSpec.outputBlack}`}</title>
            </polygon>
            <polygon
              data-levels-handle="output-white"
              role="slider"
              tabIndex={disabled ? -1 : 0}
              aria-label="出力白点"
              aria-valuemin={0}
              aria-valuemax={255}
              aria-valuenow={activeChannelSpec.outputWhite}
              points={`${outputWhiteX},12 ${outputWhiteX - 6},26 ${outputWhiteX + 6},26`}
              fill="#f1f3f8"
              stroke="#2d313a"
              strokeWidth="1.2"
              onKeyDown={(e) => handleLevelsHandleKeyDown(e, "output-white")}
              className="cursor-ew-resize outline-none"
            >
              <title>{`出力白点: ${activeChannelSpec.outputWhite}`}</title>
            </polygon>
          </svg>

          <div className="grid grid-cols-2 gap-1.5 text-[10px] tabular-nums">
            <label className="flex min-w-0 items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
              <span className="shrink-0 whitespace-nowrap">出力黒</span>
              <input
                {...buildNumericInputProps("outputBlack")}
                aria-label="出力黒点数値"
                className={`h-[20px] w-14 min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-right text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${LH_DISABLED_BTN_CLASS}`}
              />
            </label>
            <label className="flex min-w-0 items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
              <span className="shrink-0 whitespace-nowrap">出力白</span>
              <input
                {...buildNumericInputProps("outputWhite")}
                aria-label="出力白点数値"
                className={`h-[20px] w-14 min-w-0 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-canvas)] px-1 text-right text-[10px] text-[var(--text-primary)] outline-none focus:border-[var(--accent-focus)] ${LH_DISABLED_BTN_CLASS}`}
              />
            </label>
          </div>
        </div>
      </section>

      {/* =================================================================== */}
      {/* Section 2: 8-Band HSL / Selective Color Mixer                       */}
      {/* =================================================================== */}
      <section
        data-testid="photo-hsl-mixer-section"
        aria-label="HSL カラーミキサー"
        className="space-y-2 rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2"
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
            <span className="text-[11px] font-semibold tracking-[0.03em] text-[var(--text-primary)]">
              HSL / 特定色域ミキサー
            </span>
            <span className="shrink-0 whitespace-nowrap text-[10px] text-[var(--text-muted)]">
              8色帯
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              disabled={disabled || activeBandNeutral}
              data-testid="hsl-reset-band-btn"
              onClick={() => {
                if (disabledRef.current) return;
                dragControllerRef.current?.cancel();
                cancelNumericEditAndBlur();
                commitHsl(resetHslBand(latestHslRef.current, activeHslBandRef.current));
              }}
              title={`${activeBandMeta.label}の色相・彩度・輝度をリセット`}
              className="flex min-h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <span>色帯リセット</span>
            </button>
            <button
              type="button"
              disabled={disabled || hslNeutral}
              data-testid="hsl-reset-all-btn"
              onClick={() => {
                if (disabledRef.current) return;
                dragControllerRef.current?.cancel();
                cancelNumericEditAndBlur();
                commitHsl(createDefaultHslMixerState());
              }}
              title="すべての色帯の HSL 調整を初期化"
              aria-label="HSL をすべてリセット"
              className="flex min-h-[20px] shrink-0 items-center gap-0.5 whitespace-nowrap rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)] disabled:opacity-100"
            >
              <RotateCcw className="h-2.5 w-2.5 shrink-0" />
              <span>全リセット</span>
            </button>
          </div>
        </div>

        {/* Master + 8 Color Band Selector Pills */}
        <div role="tablist" aria-label="HSL 色帯選択" className="flex flex-wrap items-center gap-1">
          {HSL_COLOR_BANDS.map((band) => {
            const active = activeHslBand === band.id;
            const modified = !isHslBandNeutral(hsl[band.id]);
            const isMaster = band.id === "master";
            return (
              <button
                key={band.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-hsl-band={band.id}
                onClick={() => setActiveHslBand(band.id)}
                title={`${band.label} (${band.englishLabel})`}
                className={`relative flex h-[22px] items-center gap-1 rounded-full border px-2 text-[10px] font-medium transition-colors ${
                  active
                    ? "border-[var(--accent-focus)] bg-[var(--bg-active)] text-[var(--text-primary)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:border-[var(--select-border-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--border-default)]"
                  style={{
                    background: isMaster
                      ? "conic-gradient(#e05555, #e88c38, #e0c844, #4eb873, #38adc4, #4b8df8, #9662e8, #d958a0, #e05555)"
                      : band.swatchHex,
                  }}
                />
                <span>{band.shortLabel}</span>
                {modified && (
                  <span
                    aria-hidden="true"
                    data-hsl-modified={band.id}
                    className="inline-block h-1 w-1 rounded-full bg-[var(--accent-focus)]"
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* Active Band Header & Before/After Swatch */}
        <div className="flex items-center justify-between rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-1 text-[10px]">
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-[var(--text-primary)]">{activeBandMeta.label}</span>
            <span className="text-[10px] text-[var(--text-muted)]">
              {activeBandMeta.englishLabel}
            </span>
          </div>
          <div className="flex items-center gap-1 text-[10px] text-[var(--text-muted)]">
            <span>変化</span>
            <span
              data-testid="hsl-preview-before"
              className="inline-block h-3 w-5 rounded-l-[2px] border border-[var(--border-default)]"
              style={{ backgroundColor: previewBeforeHex }}
            />
            <span
              data-testid="hsl-preview-after"
              className="inline-block h-3 w-5 rounded-r-[2px] border border-[var(--border-default)]"
              style={{ backgroundColor: previewAfterHex }}
            />
          </div>
        </div>

        {/* Hue / Saturation / Lightness Sliders */}
        <div className="space-y-1">
          <InspectorSlider
            label="色相 (Hue)"
            value={activeBandValues.hue}
            min={-180}
            max={180}
            step={1}
            defaultValue={0}
            unit="°"
            precision={0}
            bipolar
            disabled={disabled}
            onChange={(next) => {
              if (disabledRef.current) return;
              commitHsl(
                updateHslBand(latestHslRef.current, activeHslBandRef.current, { hue: next }),
              );
            }}
          />
          <InspectorSlider
            label="彩度 (Saturation)"
            value={activeBandValues.saturation}
            min={-100}
            max={100}
            step={1}
            defaultValue={0}
            precision={0}
            bipolar
            disabled={disabled}
            onChange={(next) => {
              if (disabledRef.current) return;
              commitHsl(
                updateHslBand(latestHslRef.current, activeHslBandRef.current, {
                  saturation: next,
                }),
              );
            }}
          />
          <InspectorSlider
            label="輝度 (Lightness)"
            value={activeBandValues.lightness}
            min={-100}
            max={100}
            step={1}
            defaultValue={0}
            precision={0}
            bipolar
            disabled={disabled}
            onChange={(next) => {
              if (disabledRef.current) return;
              commitHsl(
                updateHslBand(latestHslRef.current, activeHslBandRef.current, {
                  lightness: next,
                }),
              );
            }}
          />
        </div>
      </section>

      {/* Section 3: Custom Levels & HSL Recipes + JSON Pack Share */}
      <section
        data-testid="levels-hsl-recipes-section"
        aria-label="自作レベル・HSLレシピ"
        className="rounded-[3px] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        <button
          type="button"
          aria-expanded={recipesOpen}
          data-testid="levels-hsl-recipes-toggle"
          onClick={() => setRecipesOpen((v) => !v)}
          className="flex w-full items-center justify-between gap-1.5 px-2 py-1.5 text-left text-[11px] font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          <span className="flex min-w-0 items-center gap-1">
            {recipesOpen ? (
              <ChevronDown className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            ) : (
              <ChevronRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
            )}
            <span className="truncate">自作レシピ（レベル＋HSL）</span>
            <span
              data-testid="levels-hsl-recipes-count"
              className="rounded-[2px] bg-[var(--bg-panel)] px-1 text-[10px] font-mono tabular-nums text-[var(--text-secondary)]"
            >
              {recipeState.recipes.length}
            </span>
          </span>
          {favoriteCount > 0 && (
            <span className="flex shrink-0 items-center gap-0.5 text-[10px] font-medium text-[var(--tone-amber-fg)] tabular-nums">
              <Star className="h-2.5 w-2.5 fill-current" />
              {favoriteCount}
            </span>
          )}
        </button>

        {recipesOpen && (
          <div className="space-y-1.5 border-t border-[var(--border-subtle)] p-2">
            <div className="flex items-center gap-1">
              <input
                type="text"
                disabled={disabled}
                value={recipeName}
                onFocus={() => setFocusedAuxInput("recipeName")}
                onBlur={() => setFocusedAuxInput((prev) => (prev === "recipeName" ? null : prev))}
                onChange={(e) => {
                  if (disabledRef.current) return;
                  recipeNameRef.current = e.target.value;
                  setRecipeName(e.target.value);
                }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (disabledRef.current || isImeComposingKeyEvent(e)) return;
                  if (e.key === "Enter") {
                    if (e.repeat || e.nativeEvent?.repeat) return;
                    e.preventDefault();
                    handleSaveRecipe();
                  } else if (e.key === "Escape") {
                    if (e.repeat || e.nativeEvent?.repeat) return;
                    e.preventDefault();
                    recipeNameRef.current = "";
                    setRecipeName("");
                  }
                }}
                placeholder="レシピ名（例：白背景くっきり）"
                aria-label="保存するレシピ名"
                data-testid="levels-hsl-recipe-name"
                className={`h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${LH_DISABLED_BTN_CLASS}`}
              />
              <button
                type="button"
                disabled={disabled}
                data-testid="levels-hsl-recipe-save"
                onClick={handleSaveRecipe}
                className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${LH_DISABLED_BTN_CLASS}`}
              >
                <Save className="h-3 w-3 shrink-0" />
                <span>保存</span>
              </button>
            </div>
            <input
              type="text"
              disabled={disabled}
              value={recipeMemo}
              onFocus={() => setFocusedAuxInput("recipeMemo")}
              onBlur={() => setFocusedAuxInput((prev) => (prev === "recipeMemo" ? null : prev))}
              onChange={(e) => {
                if (disabledRef.current) return;
                recipeMemoRef.current = e.target.value;
                setRecipeMemo(e.target.value);
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (disabledRef.current || isImeComposingKeyEvent(e)) return;
                if (e.key === "Escape") {
                  if (e.repeat || e.nativeEvent?.repeat) return;
                  e.preventDefault();
                  recipeMemoRef.current = "";
                  setRecipeMemo("");
                }
              }}
              placeholder="メモ（任意：肌色保護・空色強調など）"
              aria-label="レシピのメモ"
              data-testid="levels-hsl-recipe-memo"
              className={`h-[20px] w-full rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${LH_DISABLED_BTN_CLASS}`}
            />
            <div className="flex items-center gap-1">
              <label className="flex h-[20px] min-w-0 flex-1 items-center gap-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] px-1.5">
                <Search className="h-2.5 w-2.5 shrink-0 text-[var(--text-muted)]" />
                <input
                  type="search"
                  disabled={disabled}
                  value={recipeQuery}
                  onFocus={() => setFocusedAuxInput("recipeSearch")}
                  onBlur={() =>
                    setFocusedAuxInput((prev) => (prev === "recipeSearch" ? null : prev))
                  }
                  onChange={(e) => {
                    if (disabledRef.current) return;
                    setRecipeQuery(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (disabledRef.current || isImeComposingKeyEvent(e)) return;
                    if (e.key === "Escape") {
                      if (e.repeat || e.nativeEvent?.repeat) return;
                      e.preventDefault();
                      setRecipeQuery("");
                    }
                  }}
                  placeholder="レシピ検索"
                  aria-label="自作レシピを検索"
                  data-testid="levels-hsl-recipe-search"
                  className={`min-w-0 flex-1 border border-transparent bg-transparent text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none ${LH_DISABLED_BTN_CLASS}`}
                />
              </label>
              <button
                type="button"
                disabled={disabled}
                aria-pressed={favoritesOnly}
                data-testid="levels-hsl-fav-filter"
                onClick={() => {
                  if (disabledRef.current) return;
                  setFavoritesOnly((v) => !v);
                }}
                className={`flex h-[20px] shrink-0 items-center gap-0.5 rounded-[2px] border px-1.5 text-[10px] font-medium ${LH_DISABLED_BTN_CLASS} ${
                  favoritesOnly
                    ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                    : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Star className={`h-2.5 w-2.5 ${favoritesOnly ? "fill-current" : ""}`} />
                <span className="tabular-nums">{favoriteCount}</span>
              </button>
            </div>

            {visibleRecipes.length === 0 ? (
              <div
                data-testid="levels-hsl-recipes-empty"
                className="rounded-[2px] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-panel)] px-2 py-2 text-center text-[10px] text-[var(--text-muted)]"
              >
                {recipeState.recipes.length === 0
                  ? "保存済みの自作レシピはありません。"
                  : "条件に一致するレシピがありません。"}
              </div>
            ) : (
              <div
                data-testid="levels-hsl-recipes-list"
                className="max-h-36 space-y-1 overflow-y-auto pr-0.5"
              >
                {visibleRecipes.map((recipe) => {
                  const isFav = favoriteSet.has(recipe.id);
                  return (
                    <div
                      key={recipe.id}
                      data-testid="levels-hsl-recipe-item"
                      className="rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-1 text-[10px]"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <div className="flex min-w-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label={`${recipe.name} のお気に入り切替`}
                            aria-pressed={isFav}
                            data-testid="levels-hsl-recipe-fav-btn"
                            onClick={() => handleToggleFavorite(recipe.id)}
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] border border-transparent hover:bg-[var(--bg-hover)] ${LH_DISABLED_BTN_CLASS} ${
                              isFav
                                ? "text-[var(--tone-amber-fg)]"
                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            <Star className={`h-3 w-3 ${isFav ? "fill-current" : ""}`} />
                          </button>
                          <span className="truncate font-medium text-[var(--text-primary)]">
                            {recipe.name}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={disabled}
                            data-testid="levels-hsl-recipe-apply"
                            onClick={() => handleApplyRecipe(recipe)}
                            className={`rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-primary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] ${LH_DISABLED_BTN_CLASS}`}
                          >
                            適用
                          </button>
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label={`${recipe.name} を削除`}
                            data-testid="levels-hsl-recipe-delete"
                            onClick={() => handleDeleteRecipe(recipe)}
                            className={`rounded-[2px] border border-transparent p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--btn-danger-fg)] ${LH_DISABLED_BTN_CLASS}`}
                          >
                            <Trash2 className="h-2.5 w-2.5" />
                          </button>
                        </div>
                      </div>
                      {recipe.memo && (
                        <div className="mt-0.5 truncate pl-5 text-[10px] text-[var(--text-muted)]">
                          {recipe.memo}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* JSON Share Drawer */}
            <div className="border-t border-[var(--border-subtle)] pt-1">
              <button
                type="button"
                aria-expanded={shareOpen}
                data-testid="levels-hsl-json-toggle"
                onClick={() => setShareOpen((v) => !v)}
                className="flex w-full items-center justify-between gap-1 rounded-[2px] px-1 py-1 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <span className="flex items-center gap-1">
                  <FileJson className="h-3 w-3 shrink-0" />
                  <span>レシピ共有（JSON）</span>
                </span>
                {shareOpen ? (
                  <ChevronDown className="h-3 w-3 shrink-0" />
                ) : (
                  <ChevronRight className="h-3 w-3 shrink-0" />
                )}
              </button>

              {shareOpen && (
                <div
                  data-testid="levels-hsl-json-drawer"
                  className="mt-1 space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
                >
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      disabled={disabled || exportBusy || recipeState.recipes.length === 0}
                      data-testid="levels-hsl-json-export"
                      onClick={() => {
                        void handleExportJson();
                      }}
                      className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${LH_DISABLED_BTN_CLASS}`}
                    >
                      <Copy className="h-3 w-3 shrink-0" />
                      <span>JSON 書出</span>
                    </button>
                    <button
                      type="button"
                      disabled={disabled || recipeState.recipes.length === 0}
                      data-testid="levels-hsl-json-download"
                      onClick={handleDownloadJson}
                      className={`flex h-[22px] items-center justify-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${LH_DISABLED_BTN_CLASS}`}
                    >
                      <Download className="h-3 w-3 shrink-0" />
                      <span>ファイル保存</span>
                    </button>
                  </div>
                  <div className="flex items-center gap-1">
                    <label className="flex min-w-0 flex-1 items-center gap-1 text-[10px] text-[var(--text-secondary)]">
                      <span className="shrink-0">重複時</span>
                      <select
                        disabled={disabled || importBusy}
                        value={duplicateMode}
                        onChange={(e) => {
                          if (disabledRef.current || importBusyRef.current) return;
                          const nextMode = e.target.value as PhotoLevelsHslDuplicateMode;
                          duplicateModeRef.current = nextMode;
                          setDuplicateMode(nextMode);
                        }}
                        aria-label="重複レシピの取り込み方法"
                        data-testid="levels-hsl-json-duplicate-mode"
                        className={`h-[22px] min-w-0 flex-1 rounded-[2px] border border-[var(--select-border)] bg-[var(--select-bg)] px-1 text-[10px] text-[var(--select-fg)] focus:border-[var(--accent-focus)] focus:outline-none ${LH_DISABLED_BTN_CLASS}`}
                      >
                        <option value="skip">スキップ</option>
                        <option value="rename">別名追加</option>
                        <option value="overwrite">上書き</option>
                      </select>
                    </label>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      aria-label="レシピ JSON ファイルを選択"
                      onChange={(e) => {
                        void handleImportFile(e);
                      }}
                    />
                    <button
                      type="button"
                      disabled={disabled || importBusy}
                      data-testid="levels-hsl-json-file-btn"
                      onClick={() => {
                        if (disabledRef.current || importBusyRef.current) return;
                        fileInputRef.current?.click();
                      }}
                      className={`flex h-[22px] shrink-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-[10px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${LH_DISABLED_BTN_CLASS}`}
                    >
                      <Upload className="h-3 w-3 shrink-0" />
                      <span>{importBusy ? "読込中…" : "ファイル"}</span>
                    </button>
                  </div>
                  <textarea
                    disabled={disabled || importBusy}
                    value={jsonText}
                    onFocus={() => setFocusedAuxInput("jsonText")}
                    onBlur={() => setFocusedAuxInput((prev) => (prev === "jsonText" ? null : prev))}
                    onChange={(e) => {
                      if (disabledRef.current || importBusyRef.current) return;
                      setJsonText(e.target.value);
                    }}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (disabledRef.current || importBusyRef.current || isImeComposingKeyEvent(e))
                        return;
                      if (e.key === "Escape") {
                        if (e.repeat || e.nativeEvent?.repeat) return;
                        e.preventDefault();
                        setJsonText("");
                      }
                    }}
                    rows={4}
                    placeholder="書き出した JSON をコピー、またはここに貼り付けて取り込み"
                    aria-label="レシピ共有 JSON テキスト"
                    data-testid="levels-hsl-json-textarea"
                    className={`w-full rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1.5 font-mono text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${LH_DISABLED_BTN_CLASS}`}
                  />
                  <button
                    type="button"
                    disabled={disabled || importBusy || jsonText.trim().length === 0}
                    data-testid="levels-hsl-json-import"
                    onClick={() => handleImportJson(jsonText)}
                    className={`flex h-[22px] w-full items-center justify-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-tint)] px-2 text-[10px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${LH_DISABLED_BTN_CLASS}`}
                  >
                    <Upload className="h-3 w-3 shrink-0" />
                    <span>JSON を取り込み</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
