import { useSyncExternalStore } from "react";
import { ZERO_CLIP_ADJUSTMENT } from "../../app/studioTypes";
import type {
  ClipColorAdjustmentDto,
  TimelineClipDto_Serialize,
  TimelineSnapshotDto_Serialize,
} from "../../generated/bindings";
import type { WhiteBalanceMode } from "../color/ColorMatchWipePanel";
import {
  type ColorMatchWipeState,
  clampColorMatchStrength,
  cloneColorMatchWipeState,
  createDefaultColorMatchWipeState,
} from "../color/clipColorMatchStore";
import { resolveLutStorage } from "../color/clipLutStore";
import {
  createNeutralWhiteBalanceSolution,
  type WhiteBalanceSolution,
} from "../color/colorMatchEngine";
import {
  clampLutIntensity,
  createDefaultLutGradingState,
  type LutGradingState,
} from "../color/LutBrowserPanel";
import {
  type ColorGradeClipboard,
  type ColorWheelVector,
  clampWheelPoint,
  deriveWheelsFromClipAdjustment,
  mapWheelsToClipAdjustment,
  type ThreeWayColorWheels,
  ZERO_WHEEL_VECTOR,
} from "./colorWheelsModel";

export const POWER_GRADES_STORAGE_KEY = "shitateya:powerGrades:v1";
export const POWER_GRADES_JSON_FORMAT = "shitateya-powergrades";
export const POWER_GRADES_JSON_VERSION = 1;

export type PowerGradeCategory = "cinema" | "portrait" | "night" | "vlog" | "custom";

export interface PowerGradeCategoryMeta {
  readonly id: PowerGradeCategory;
  readonly label: string;
}

export const POWER_GRADE_CATEGORIES: readonly PowerGradeCategoryMeta[] = [
  { id: "cinema", label: "シネマ" },
  { id: "portrait", label: "人物" },
  { id: "night", label: "夜景" },
  { id: "vlog", label: "Vlog" },
  { id: "custom", label: "カスタム" },
] as const;

export interface GradeRecipeColor {
  readonly wheels: ThreeWayColorWheels;
  readonly offset: ColorWheelVector;
  readonly exposure: number;
  readonly contrast: number;
  readonly highlights: number;
  readonly shadows: number;
  readonly saturation: number;
  readonly temperature: number;
  readonly tint: number;
  readonly hue: number;
}

export interface GradeRecipeLut {
  readonly lutId: string | null;
  readonly intensity: number;
  readonly bypassed?: boolean;
}

export interface GradeRecipeWhiteBalance {
  readonly temperature: number;
  readonly tint: number;
  readonly mode: WhiteBalanceMode;
  readonly strength: number;
  readonly enabled: boolean;
  readonly solution: WhiteBalanceSolution;
  readonly whitePointRgb: readonly [number, number, number];
}

export interface GradeRecipe {
  readonly color: GradeRecipeColor;
  readonly lut?: GradeRecipeLut;
  readonly whiteBalance?: GradeRecipeWhiteBalance;
}

export interface GradePasteMask {
  readonly wheels: boolean;
  readonly tone: boolean;
  readonly whiteBalance: boolean;
  readonly lut: boolean;
  readonly nodes?: boolean;
  readonly curves?: boolean;
}

export const DEFAULT_GRADE_PASTE_MASK: GradePasteMask = {
  wheels: true,
  tone: true,
  whiteBalance: true,
  lut: true,
  nodes: true,
  curves: true,
};

export interface PowerGradeStill {
  readonly id: string;
  readonly name: string;
  readonly category: PowerGradeCategory;
  readonly createdAt: string;
  readonly recipe: GradeRecipe;
  /** 3-color preview palette derived from Lift / Gamma / Gain / Temperature */
  readonly swatches: readonly [string, string, string];
  readonly builtIn?: boolean;
}

export interface ClipColorProContext {
  readonly wheels?: ThreeWayColorWheels;
  readonly offset?: ColorWheelVector;
  readonly lutGrading?: LutGradingState | null;
  readonly colorMatch?: ColorMatchWipeState | null;
  readonly lutByClip?: Readonly<Record<string, LutGradingState | undefined>>;
  readonly colorMatchByClip?: Readonly<Record<string, ColorMatchWipeState | undefined>>;
  readonly wheelsByClip?: Readonly<Record<string, ThreeWayColorWheels | undefined>>;
}

export interface AppliedClipProEditsPatch {
  readonly lutGrading?: LutGradingState;
  readonly colorMatch?: ColorMatchWipeState;
  readonly wheels?: ThreeWayColorWheels;
}

export interface AppliedClipGradeResult {
  readonly clipId: string;
  readonly adjustment: ClipColorAdjustmentDto;
  readonly wheels: ThreeWayColorWheels;
  readonly lutPatch?: LutGradingState;
  readonly colorMatchPatch?: ColorMatchWipeState;
  readonly proEditsPatch: AppliedClipProEditsPatch;
  readonly changed: boolean;
}

export interface TrackScopedClip {
  readonly trackId: string;
  readonly clip: TimelineClipDto_Serialize;
}

export interface BatchGradeApplyOptions {
  readonly proEdits?: ClipColorProContext;
  readonly selectedClipIds?: readonly string[];
}

export interface BatchGradeApplyPatch extends AppliedClipGradeResult {
  readonly trackId: string;
}

export interface BatchGradeApplyResult {
  readonly trackId: string;
  readonly updatedCount: number;
  readonly patches: readonly BatchGradeApplyPatch[];
}

export type ParsePowerGradesJsonResult =
  | { readonly ok: true; readonly stills: PowerGradeStill[] }
  | { readonly ok: false; readonly error: string };

const VALID_CATEGORIES = new Set<PowerGradeCategory>([
  "cinema",
  "portrait",
  "night",
  "vlog",
  "custom",
]);
const VALID_WB_MODES = new Set<WhiteBalanceMode>(["none", "gray-world", "white-point"]);

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(min, Math.min(max, val));
}

function roundTo(val: number, digits = 2): number {
  const factor = 10 ** digits;
  const rounded = Math.round(val * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function clampByte(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(255, Math.round(value)));
}

function normalizeWheelVector(raw: unknown): ColorWheelVector {
  if (!raw || typeof raw !== "object") {
    return { ...ZERO_WHEEL_VECTOR };
  }
  const obj = raw as Record<string, unknown>;
  const pt = clampWheelPoint(
    typeof obj.x === "number" ? obj.x : 0,
    typeof obj.y === "number" ? obj.y : 0,
  );
  const luma = roundTo(clamp(typeof obj.luma === "number" ? obj.luma : 0, -1, 1), 2);
  return { x: pt.x, y: pt.y, luma };
}

function cloneWheels(wheels: ThreeWayColorWheels): ThreeWayColorWheels {
  return {
    lift: { ...wheels.lift },
    gamma: { ...wheels.gamma },
    gain: { ...wheels.gain },
  };
}

function cloneAdjustment(adj: ClipColorAdjustmentDto | null | undefined): ClipColorAdjustmentDto {
  return {
    exposure: roundTo(clamp(adj?.exposure ?? 0, -3, 3), 2),
    contrast: roundTo(clamp(adj?.contrast ?? 0, -1, 1), 2),
    highlights: roundTo(clamp(adj?.highlights ?? 0, -1, 1), 2),
    shadows: roundTo(clamp(adj?.shadows ?? 0, -1, 1), 2),
    saturation: roundTo(clamp(adj?.saturation ?? 0, -1, 1), 2),
    temperature: roundTo(clamp(adj?.temperature ?? 0, -1, 1), 2),
    tint: roundTo(clamp(adj?.tint ?? 0, -1, 1), 2),
  };
}

function normalizeWhiteBalanceSolution(raw: unknown): WhiteBalanceSolution {
  const defaults = createNeutralWhiteBalanceSolution();
  if (!raw || typeof raw !== "object") return defaults;
  const obj = raw as Record<string, unknown>;
  const readGain = (val: unknown, fallback: number) =>
    typeof val === "number" && Number.isFinite(val) ? roundTo(clamp(val, 0.2, 6.0), 4) : fallback;
  return {
    rGain: readGain(obj.rGain, defaults.rGain),
    gGain: readGain(obj.gGain, defaults.gGain),
    bGain: readGain(obj.bGain, defaults.bGain),
    temperatureDelta:
      typeof obj.temperatureDelta === "number" && Number.isFinite(obj.temperatureDelta)
        ? roundTo(clamp(obj.temperatureDelta, -100, 100), 1)
        : 0,
    tintDelta:
      typeof obj.tintDelta === "number" && Number.isFinite(obj.tintDelta)
        ? roundTo(clamp(obj.tintDelta, -100, 100), 1)
        : 0,
  };
}

function normalizeGradeRecipe(raw: unknown): GradeRecipe | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (!obj.color || typeof obj.color !== "object") return null;
  const c = obj.color as Record<string, unknown>;

  const rawAdj: ClipColorAdjustmentDto = {
    exposure: typeof c.exposure === "number" ? c.exposure : 0,
    contrast: typeof c.contrast === "number" ? c.contrast : 0,
    highlights: typeof c.highlights === "number" ? c.highlights : 0,
    shadows: typeof c.shadows === "number" ? c.shadows : 0,
    saturation: typeof c.saturation === "number" ? c.saturation : 0,
    temperature: typeof c.temperature === "number" ? c.temperature : 0,
    tint: typeof c.tint === "number" ? c.tint : 0,
  };
  const safeAdj = cloneAdjustment(rawAdj);

  const rawWheels =
    c.wheels && typeof c.wheels === "object" ? (c.wheels as Record<string, unknown>) : null;
  const derived = deriveWheelsFromClipAdjustment(safeAdj);
  const wheels: ThreeWayColorWheels = rawWheels
    ? {
        lift: normalizeWheelVector(rawWheels.lift),
        gamma: normalizeWheelVector(rawWheels.gamma),
        gain: normalizeWheelVector(rawWheels.gain),
      }
    : derived;
  const offset = normalizeWheelVector(c.offset);
  const hue = roundTo(clamp(typeof c.hue === "number" ? c.hue : 0, -180, 180), 1);

  let lut: GradeRecipeLut | undefined;
  if (obj.lut && typeof obj.lut === "object") {
    const rawLut = obj.lut as Record<string, unknown>;
    const lutId =
      typeof rawLut.lutId === "string" && rawLut.lutId.trim().length > 0
        ? rawLut.lutId.trim()
        : null;
    const intensity =
      typeof rawLut.intensity === "number" ? clampLutIntensity(rawLut.intensity) : 1;
    const bypassed = Boolean(rawLut.bypassed);
    lut = { lutId, intensity, bypassed };
  }

  let whiteBalance: GradeRecipeWhiteBalance | undefined;
  if (obj.whiteBalance && typeof obj.whiteBalance === "object") {
    const rawWb = obj.whiteBalance as Record<string, unknown>;
    const mode: WhiteBalanceMode =
      typeof rawWb.mode === "string" && VALID_WB_MODES.has(rawWb.mode as WhiteBalanceMode)
        ? (rawWb.mode as WhiteBalanceMode)
        : "none";
    const rawWp = Array.isArray(rawWb.whitePointRgb) ? rawWb.whitePointRgb : [255, 255, 255];
    whiteBalance = {
      temperature: roundTo(
        clamp(
          typeof rawWb.temperature === "number" ? rawWb.temperature : (safeAdj.temperature ?? 0),
          -1,
          1,
        ),
        2,
      ),
      tint: roundTo(
        clamp(typeof rawWb.tint === "number" ? rawWb.tint : (safeAdj.tint ?? 0), -1, 1),
        2,
      ),
      mode,
      strength: typeof rawWb.strength === "number" ? clampColorMatchStrength(rawWb.strength) : 1,
      enabled:
        typeof rawWb.enabled === "boolean" ? rawWb.enabled && mode !== "none" : mode !== "none",
      solution: normalizeWhiteBalanceSolution(rawWb.solution),
      whitePointRgb: [clampByte(rawWp[0], 255), clampByte(rawWp[1], 255), clampByte(rawWp[2], 255)],
    };
  }

  return {
    color: {
      wheels,
      offset,
      exposure: safeAdj.exposure ?? 0,
      contrast: safeAdj.contrast ?? 0,
      highlights: safeAdj.highlights ?? 0,
      shadows: safeAdj.shadows ?? 0,
      saturation: safeAdj.saturation ?? 0,
      temperature: safeAdj.temperature ?? 0,
      tint: safeAdj.tint ?? 0,
      hue,
    },
    ...(lut ? { lut } : {}),
    ...(whiteBalance ? { whiteBalance } : {}),
  };
}

export function cloneGradeRecipe(recipe: GradeRecipe): GradeRecipe {
  return {
    color: {
      wheels: cloneWheels(recipe.color.wheels),
      offset: { ...recipe.color.offset },
      exposure: recipe.color.exposure,
      contrast: recipe.color.contrast,
      highlights: recipe.color.highlights,
      shadows: recipe.color.shadows,
      saturation: recipe.color.saturation,
      temperature: recipe.color.temperature,
      tint: recipe.color.tint,
      hue: recipe.color.hue,
    },
    ...(recipe.lut ? { lut: { ...recipe.lut } } : {}),
    ...(recipe.whiteBalance
      ? {
          whiteBalance: {
            ...recipe.whiteBalance,
            solution: { ...recipe.whiteBalance.solution },
            whitePointRgb: [
              recipe.whiteBalance.whitePointRgb[0],
              recipe.whiteBalance.whitePointRgb[1],
              recipe.whiteBalance.whitePointRgb[2],
            ],
          },
        }
      : {}),
  };
}

function rgbFloatToHex(r: number, g: number, b: number): string {
  const toByte = (v: number) =>
    Math.round(clamp(v, 0, 1) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`;
}

/**
 * Computes a 3-stop Lift / Gamma / Gain visual preview palette (`[liftHex, gammaHex, gainHex]`)
 * directly from the recipe's 3-way wheels, temperature/tint, exposure, contrast, and saturation.
 */
export function deriveGradeSwatches(recipe: GradeRecipe): readonly [string, string, string] {
  const { color } = recipe;
  const temp = recipe.whiteBalance?.temperature ?? color.temperature;
  const tint = recipe.whiteBalance?.tint ?? color.tint;
  const satScale = 1 + clamp(color.saturation, -1, 1) * 0.55;
  const expShift = clamp(color.exposure, -3, 3) * 0.08;
  const contrastFactor = clamp(color.contrast, -1, 1);

  const computeStop = (
    baseLuma: number,
    wheel: ColorWheelVector,
    contrastDir: number,
    chromaGain: number,
  ): string => {
    const luma = clamp(
      baseLuma + wheel.luma * 0.16 + expShift + contrastDir * contrastFactor * 0.1,
      0.06,
      0.95,
    );
    const warmAxis = clamp(wheel.x * 0.65 + temp * 0.45 + color.offset.x * 0.25, -1, 1);
    const magentaAxis = clamp(wheel.y * 0.65 + tint * 0.45 + color.offset.y * 0.25, -1, 1);

    let r = luma + warmAxis * chromaGain + magentaAxis * (chromaGain * 0.45);
    let g = luma + warmAxis * (chromaGain * 0.12) - magentaAxis * (chromaGain * 0.6);
    let b = luma - warmAxis * chromaGain + magentaAxis * (chromaGain * 0.45);

    const avg = (r + g + b) / 3;
    r = avg + (r - avg) * satScale;
    g = avg + (g - avg) * satScale;
    b = avg + (b - avg) * satScale;

    return rgbFloatToHex(r, g, b);
  };

  return [
    computeStop(0.2, color.wheels.lift, -1, 0.24),
    computeStop(0.5, color.wheels.gamma, 0, 0.26),
    computeStop(0.8, color.wheels.gain, 1, 0.24),
  ];
}

function buildBuiltInStill(params: {
  id: string;
  name: string;
  category: Exclude<PowerGradeCategory, "custom">;
  wheels: ThreeWayColorWheels;
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  saturation: number;
  temperature: number;
  tint: number;
  lutId: string | null;
  lutIntensity: number;
}): PowerGradeStill {
  const recipe: GradeRecipe = {
    color: {
      wheels: cloneWheels(params.wheels),
      offset: { ...ZERO_WHEEL_VECTOR },
      exposure: params.exposure,
      contrast: params.contrast,
      highlights: params.highlights,
      shadows: params.shadows,
      saturation: params.saturation,
      temperature: params.temperature,
      tint: params.tint,
      hue: 0,
    },
    lut: {
      lutId: params.lutId,
      intensity: params.lutIntensity,
      bypassed: false,
    },
    whiteBalance: {
      temperature: params.temperature,
      tint: params.tint,
      mode: "none",
      strength: 1,
      enabled: false,
      solution: createNeutralWhiteBalanceSolution(),
      whitePointRgb: [255, 255, 255],
    },
  };
  return {
    id: params.id,
    name: params.name,
    category: params.category,
    createdAt: "2026-01-01T00:00:00.000Z",
    recipe,
    swatches: deriveGradeSwatches(recipe),
    builtIn: true,
  };
}

/**
 * 6 studio-grade built-in PowerGrades (non-deletable, can be duplicated/applied).
 */
export const BUILTIN_POWER_GRADES: readonly PowerGradeStill[] = [
  buildBuiltInStill({
    id: "pg-builtin-cinema-teal-orange",
    name: "シネマ・ティール＆オレンジ",
    category: "cinema",
    wheels: {
      lift: { x: -0.42, y: -0.08, luma: -0.14 },
      gamma: { x: 0.14, y: 0.04, luma: 0.02 },
      gain: { x: 0.36, y: 0.06, luma: 0.16 },
    },
    exposure: 0.05,
    contrast: 0.24,
    highlights: 0.16,
    shadows: -0.14,
    saturation: 0.12,
    temperature: 0.08,
    tint: 0.02,
    lutId: "teal-orange",
    lutIntensity: 0.72,
  }),
  buildBuiltInStill({
    id: "pg-builtin-portrait-clear-skin",
    name: "商用ポートレート・透明肌",
    category: "portrait",
    wheels: {
      lift: { x: -0.06, y: 0.04, luma: 0.08 },
      gamma: { x: 0.12, y: 0.08, luma: 0.1 },
      gain: { x: 0.06, y: 0.02, luma: 0.08 },
    },
    exposure: 0.18,
    contrast: 0.06,
    highlights: 0.08,
    shadows: 0.08,
    saturation: -0.06,
    temperature: 0.06,
    tint: 0.05,
    lutId: "clean-commercial",
    lutIntensity: 0.45,
  }),
  buildBuiltInStill({
    id: "pg-builtin-golden-hour",
    name: "夕暮れゴールデンアワー",
    category: "cinema",
    wheels: {
      lift: { x: 0.08, y: 0.04, luma: 0.04 },
      gamma: { x: 0.34, y: 0.08, luma: 0.08 },
      gain: { x: 0.46, y: 0.1, luma: 0.18 },
    },
    exposure: 0.14,
    contrast: 0.14,
    highlights: 0.18,
    shadows: 0.04,
    saturation: 0.16,
    temperature: 0.36,
    tint: 0.08,
    lutId: "warm-golden",
    lutIntensity: 0.78,
  }),
  buildBuiltInStill({
    id: "pg-builtin-tokyo-neon-night",
    name: "東京ネオンナイト",
    category: "night",
    wheels: {
      lift: { x: -0.52, y: 0.12, luma: -0.22 },
      gamma: { x: -0.18, y: 0.24, luma: -0.04 },
      gain: { x: 0.22, y: 0.28, luma: 0.2 },
    },
    exposure: -0.08,
    contrast: 0.32,
    highlights: 0.2,
    shadows: -0.22,
    saturation: 0.26,
    temperature: -0.24,
    tint: 0.2,
    lutId: "teal-orange",
    lutIntensity: 0.65,
  }),
  buildBuiltInStill({
    id: "pg-builtin-documentary-film",
    name: "ドキュメンタリー・フィルム",
    category: "cinema",
    wheels: {
      lift: { x: -0.16, y: -0.06, luma: 0.06 },
      gamma: { x: 0.06, y: -0.04, luma: -0.02 },
      gain: { x: 0.18, y: 0.02, luma: 0.06 },
    },
    exposure: 0.0,
    contrast: 0.16,
    highlights: 0.06,
    shadows: 0.06,
    saturation: -0.14,
    temperature: 0.04,
    tint: -0.03,
    lutId: "kodak-2383",
    lutIntensity: 0.7,
  }),
  buildBuiltInStill({
    id: "pg-builtin-daylight-clear-vlog",
    name: "デイライト・クリアVlog",
    category: "vlog",
    wheels: {
      lift: { x: -0.04, y: 0.0, luma: 0.1 },
      gamma: { x: 0.04, y: 0.0, luma: 0.12 },
      gain: { x: 0.08, y: 0.0, luma: 0.14 },
    },
    exposure: 0.24,
    contrast: 0.12,
    highlights: 0.14,
    shadows: 0.1,
    saturation: 0.14,
    temperature: 0.04,
    tint: 0.0,
    lutId: "clean-commercial",
    lutIntensity: 0.55,
  }),
] as const;

const BUILTIN_STILL_IDS = new Set<string>(BUILTIN_POWER_GRADES.map((s) => s.id));

export function getBuiltInPowerGrades(): PowerGradeStill[] {
  return BUILTIN_POWER_GRADES.map((still) => ({
    ...still,
    recipe: cloneGradeRecipe(still.recipe),
    swatches: [still.swatches[0], still.swatches[1], still.swatches[2]],
  }));
}

export function getPowerGradeCategoryLabel(category: PowerGradeCategory): string {
  return POWER_GRADE_CATEGORIES.find((entry) => entry.id === category)?.label ?? "カスタム";
}

export function hasAnyGradePasteMaskSelected(mask: GradePasteMask): boolean {
  return Boolean(
    mask.wheels || mask.tone || mask.whiteBalance || mask.lut || mask.nodes || mask.curves,
  );
}

function resolveClipContext(
  clip: TimelineClipDto_Serialize,
  proEdits?: ClipColorProContext,
): {
  wheels: ThreeWayColorWheels;
  offset: ColorWheelVector;
  lutGrading: LutGradingState | null;
  colorMatch: ColorMatchWipeState | null;
} {
  const safeAdj = cloneAdjustment(clip.adjustment);
  const wheels =
    proEdits?.wheels ??
    proEdits?.wheelsByClip?.[clip.id] ??
    deriveWheelsFromClipAdjustment(safeAdj);
  const offset = proEdits?.offset ?? { ...ZERO_WHEEL_VECTOR };
  const lutGrading =
    proEdits?.lutGrading !== undefined
      ? proEdits.lutGrading
      : (proEdits?.lutByClip?.[clip.id] ?? null);
  const colorMatch =
    proEdits?.colorMatch !== undefined
      ? proEdits.colorMatch
      : (proEdits?.colorMatchByClip?.[clip.id] ?? null);
  return {
    wheels: cloneWheels(wheels),
    offset: { ...offset },
    lutGrading: lutGrading ? { ...lutGrading } : null,
    colorMatch: colorMatch ? cloneColorMatchWipeState(colorMatch) : null,
  };
}

/**
 * Extracts a complete non-destructive `GradeRecipe` from a timeline clip and its
 * associated pro-edits context (3-way wheels, 3D LUT, and Auto White Balance).
 */
export function extractGradeRecipeFromClip(
  clip: TimelineClipDto_Serialize,
  proEdits?: ClipColorProContext,
): GradeRecipe {
  const adj = cloneAdjustment(clip.adjustment);
  const ctx = resolveClipContext(clip, proEdits);

  const lut: GradeRecipeLut | undefined = ctx.lutGrading
    ? {
        lutId: ctx.lutGrading.selectedLutId,
        intensity: clampLutIntensity(ctx.lutGrading.intensity),
        bypassed: Boolean(ctx.lutGrading.bypassed),
      }
    : undefined;

  const whiteBalance: GradeRecipeWhiteBalance = {
    temperature: adj.temperature ?? 0,
    tint: adj.tint ?? 0,
    mode: ctx.colorMatch?.whiteBalanceMode ?? "none",
    strength: ctx.colorMatch ? clampColorMatchStrength(ctx.colorMatch.whiteBalanceStrength) : 1,
    enabled: Boolean(ctx.colorMatch?.whiteBalanceEnabled),
    solution: ctx.colorMatch
      ? { ...ctx.colorMatch.whiteBalance }
      : createNeutralWhiteBalanceSolution(),
    whitePointRgb: ctx.colorMatch
      ? [
          ctx.colorMatch.whitePointRgb[0],
          ctx.colorMatch.whitePointRgb[1],
          ctx.colorMatch.whitePointRgb[2],
        ]
      : [255, 255, 255],
  };

  return {
    color: {
      wheels: ctx.wheels,
      offset: ctx.offset,
      exposure: adj.exposure ?? 0,
      contrast: adj.contrast ?? 0,
      highlights: adj.highlights ?? 0,
      shadows: adj.shadows ?? 0,
      saturation: adj.saturation ?? 0,
      temperature: adj.temperature ?? 0,
      tint: adj.tint ?? 0,
      hue: 0,
    },
    ...(lut ? { lut } : {}),
    whiteBalance,
  };
}

/**
 * Builds a `GradeRecipe` from an existing `ColorGradeClipboard` entry.
 */
export function extractGradeRecipeFromClipboard(clipboard: ColorGradeClipboard): GradeRecipe {
  const adj = cloneAdjustment(clipboard.adjustment);
  const cm = clipboard.colorMatch ?? null;
  return {
    color: {
      wheels: cloneWheels(clipboard.wheels),
      offset: { ...ZERO_WHEEL_VECTOR },
      exposure: adj.exposure ?? 0,
      contrast: adj.contrast ?? 0,
      highlights: adj.highlights ?? 0,
      shadows: adj.shadows ?? 0,
      saturation: adj.saturation ?? 0,
      temperature: adj.temperature ?? 0,
      tint: adj.tint ?? 0,
      hue: 0,
    },
    ...(clipboard.lutGrading
      ? {
          lut: {
            lutId: clipboard.lutGrading.selectedLutId,
            intensity: clampLutIntensity(clipboard.lutGrading.intensity),
            bypassed: Boolean(clipboard.lutGrading.bypassed),
          },
        }
      : {}),
    whiteBalance: {
      temperature: adj.temperature ?? 0,
      tint: adj.tint ?? 0,
      mode: cm?.whiteBalanceMode ?? "none",
      strength: cm ? clampColorMatchStrength(cm.whiteBalanceStrength) : 1,
      enabled: Boolean(cm?.whiteBalanceEnabled),
      solution: cm ? { ...cm.whiteBalance } : createNeutralWhiteBalanceSolution(),
      whitePointRgb: cm
        ? [cm.whitePointRgb[0], cm.whitePointRgb[1], cm.whitePointRgb[2]]
        : [255, 255, 255],
    },
  };
}

/**
 * Pure non-destructive selective grade application onto a single clip.
 * Never mutates inputs and strictly preserves any attributes excluded by `mask`.
 */
export function applyGradeRecipeToClip(
  clip: TimelineClipDto_Serialize,
  recipe: GradeRecipe,
  mask: GradePasteMask = DEFAULT_GRADE_PASTE_MASK,
  proEdits?: ClipColorProContext,
): AppliedClipGradeResult {
  const currentAdj = cloneAdjustment(clip.adjustment ?? ZERO_CLIP_ADJUSTMENT);
  const currentCtx = resolveClipContext(clip, proEdits);

  if (!hasAnyGradePasteMaskSelected(mask)) {
    return {
      clipId: clip.id,
      adjustment: currentAdj,
      wheels: currentCtx.wheels,
      proEditsPatch: {},
      changed: false,
    };
  }

  let nextExposure = currentAdj.exposure ?? 0;
  let nextContrast = currentAdj.contrast ?? 0;
  let nextHighlights = currentAdj.highlights ?? 0;
  let nextShadows = currentAdj.shadows ?? 0;
  let nextSaturation = currentAdj.saturation ?? 0;
  let nextTemperature = currentAdj.temperature ?? 0;
  let nextTint = currentAdj.tint ?? 0;

  let nextWheels: ThreeWayColorWheels = cloneWheels(currentCtx.wheels);

  if (mask.wheels) {
    const wheelMapped = mapWheelsToClipAdjustment(recipe.color.wheels, currentAdj);
    nextShadows = roundTo(clamp(recipe.color.shadows, -1, 1), 2);
    nextHighlights = roundTo(clamp(recipe.color.highlights, -1, 1), 2);
    nextExposure = roundTo(clamp(wheelMapped.exposure ?? recipe.color.exposure, -3, 3), 2);
    nextContrast = roundTo(clamp(wheelMapped.contrast ?? recipe.color.contrast, -1, 1), 2);
    nextWheels = cloneWheels(recipe.color.wheels);
  }

  if (mask.tone) {
    nextExposure = roundTo(clamp(recipe.color.exposure, -3, 3), 2);
    nextContrast = roundTo(clamp(recipe.color.contrast, -1, 1), 2);
    nextSaturation = roundTo(clamp(recipe.color.saturation, -1, 1), 2);
    if (!mask.wheels) {
      // Keep wheel vectors consistent with tone-adjusted exposure while preserving lift/gain chroma
      const derivedLuma = deriveWheelsFromClipAdjustment({
        ...currentAdj,
        exposure: nextExposure,
        contrast: nextContrast,
        highlights: nextHighlights,
        shadows: nextShadows,
      });
      nextWheels = {
        lift: { ...nextWheels.lift },
        gamma: { ...nextWheels.gamma, luma: derivedLuma.gamma.luma },
        gain: { ...nextWheels.gain },
      };
    }
  }

  let colorMatchPatch: ColorMatchWipeState | undefined;
  if (mask.whiteBalance) {
    nextTemperature = roundTo(
      clamp(recipe.whiteBalance?.temperature ?? recipe.color.temperature, -1, 1),
      2,
    );
    nextTint = roundTo(clamp(recipe.whiteBalance?.tint ?? recipe.color.tint, -1, 1), 2);

    const baseColorMatch = currentCtx.colorMatch
      ? cloneColorMatchWipeState(currentCtx.colorMatch)
      : createDefaultColorMatchWipeState();
    if (recipe.whiteBalance) {
      colorMatchPatch = {
        ...baseColorMatch,
        whiteBalance: { ...recipe.whiteBalance.solution },
        whiteBalanceMode: recipe.whiteBalance.mode,
        whiteBalanceStrength: clampColorMatchStrength(recipe.whiteBalance.strength),
        whiteBalanceEnabled: recipe.whiteBalance.enabled && recipe.whiteBalance.mode !== "none",
        whitePointRgb: [
          recipe.whiteBalance.whitePointRgb[0],
          recipe.whiteBalance.whitePointRgb[1],
          recipe.whiteBalance.whitePointRgb[2],
        ],
      };
    }
  }

  let lutPatch: LutGradingState | undefined;
  if (mask.lut) {
    if (recipe.lut) {
      lutPatch = {
        selectedLutId: recipe.lut.lutId,
        intensity: clampLutIntensity(recipe.lut.intensity),
        bypassed: Boolean(recipe.lut.bypassed),
      };
    } else {
      lutPatch = createDefaultLutGradingState();
    }
  }

  const nextAdjustment: ClipColorAdjustmentDto = {
    exposure: nextExposure,
    contrast: nextContrast,
    highlights: nextHighlights,
    shadows: nextShadows,
    saturation: nextSaturation,
    temperature: nextTemperature,
    tint: nextTint,
  };

  return {
    clipId: clip.id,
    adjustment: nextAdjustment,
    wheels: nextWheels,
    ...(lutPatch ? { lutPatch } : {}),
    ...(colorMatchPatch ? { colorMatchPatch } : {}),
    proEditsPatch: {
      ...(mask.wheels || mask.tone ? { wheels: nextWheels } : {}),
      ...(lutPatch ? { lutGrading: lutPatch } : {}),
      ...(colorMatchPatch ? { colorMatch: colorMatchPatch } : {}),
    },
    changed: true,
  };
}

function isTrackScopedClip(
  entry: TimelineClipDto_Serialize | TrackScopedClip,
): entry is TrackScopedClip {
  return "clip" in entry && "trackId" in entry;
}

/**
 * Applies a `GradeRecipe` cleanly to all clips on `trackId` (or only `options.selectedClipIds`),
 * returning the updated clip count and immutable per-clip color + pro-edits patches.
 */
export function applyGradeRecipeToTrackClips(
  clips: readonly (TimelineClipDto_Serialize | TrackScopedClip)[],
  trackId: string,
  recipe: GradeRecipe,
  mask: GradePasteMask = DEFAULT_GRADE_PASTE_MASK,
  options: BatchGradeApplyOptions = {},
): BatchGradeApplyResult {
  if (!hasAnyGradePasteMaskSelected(mask)) {
    return { trackId, updatedCount: 0, patches: [] };
  }

  const selectedSet =
    options.selectedClipIds && options.selectedClipIds.length > 0
      ? new Set(options.selectedClipIds)
      : null;

  const patches: BatchGradeApplyPatch[] = [];

  for (const entry of clips) {
    if (isTrackScopedClip(entry)) {
      if (entry.trackId !== trackId) continue;
      if (selectedSet && !selectedSet.has(entry.clip.id)) continue;
      const applied = applyGradeRecipeToClip(entry.clip, recipe, mask, options.proEdits);
      if (applied.changed) {
        patches.push({ ...applied, trackId: entry.trackId });
      }
    } else {
      if (selectedSet && !selectedSet.has(entry.id)) continue;
      const applied = applyGradeRecipeToClip(entry, recipe, mask, options.proEdits);
      if (applied.changed) {
        patches.push({ ...applied, trackId });
      }
    }
  }

  return {
    trackId,
    updatedCount: patches.length,
    patches,
  };
}

/**
 * Convenience helper applying a `GradeRecipe` to every clip on `trackId` within a timeline snapshot,
 * leaving all clips on other tracks completely untouched.
 */
export function applyGradeRecipeToTimelineTrack(
  timeline: TimelineSnapshotDto_Serialize,
  trackId: string,
  recipe: GradeRecipe,
  mask: GradePasteMask = DEFAULT_GRADE_PASTE_MASK,
  options: BatchGradeApplyOptions = {},
): BatchGradeApplyResult {
  const scoped: TrackScopedClip[] = [];
  for (const track of timeline.tracks) {
    for (const clip of track.clips) {
      scoped.push({ trackId: track.id, clip });
    }
  }
  return applyGradeRecipeToTrackClips(scoped, trackId, recipe, mask, options);
}

/**
 * Grabs a new custom `PowerGradeStill` from a timeline clip with derived Lift/Gamma/Gain swatches.
 */
export function grabStillFromClip(
  name: string,
  category: PowerGradeCategory,
  clip: TimelineClipDto_Serialize,
  proEdits?: ClipColorProContext,
): PowerGradeStill {
  const trimmedName = name.trim() || `${clip.name} スチル`;
  const safeCategory: PowerGradeCategory = VALID_CATEGORIES.has(category) ? category : "custom";
  const recipe = extractGradeRecipeFromClip(clip, proEdits);
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  return {
    id: `pg-custom-${stamp}-${rand}`,
    name: trimmedName,
    category: safeCategory,
    createdAt: new Date().toISOString(),
    recipe,
    swatches: deriveGradeSwatches(recipe),
    builtIn: false,
  };
}

function normalizePowerGradeStill(raw: unknown): PowerGradeStill | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" && obj.id.trim().length > 0 ? obj.id.trim() : null;
  const name = typeof obj.name === "string" && obj.name.trim().length > 0 ? obj.name.trim() : null;
  const recipe = normalizeGradeRecipe(obj.recipe);
  if (!id || !name || !recipe) return null;

  const category: PowerGradeCategory =
    typeof obj.category === "string" && VALID_CATEGORIES.has(obj.category as PowerGradeCategory)
      ? (obj.category as PowerGradeCategory)
      : "custom";
  const createdAt =
    typeof obj.createdAt === "string" && obj.createdAt.trim().length > 0
      ? obj.createdAt.trim()
      : new Date().toISOString();

  const swatches = deriveGradeSwatches(recipe);
  const builtIn = BUILTIN_STILL_IDS.has(id);

  return {
    id,
    name,
    category,
    createdAt,
    recipe,
    swatches,
    builtIn,
  };
}

export function deletePowerGradeStill(
  stills: readonly PowerGradeStill[],
  stillId: string,
): PowerGradeStill[] {
  return stills.filter((still) => still.id !== stillId || Boolean(still.builtIn));
}

export function duplicatePowerGradeStill(
  stills: readonly PowerGradeStill[],
  stillId: string,
  customName?: string,
): { readonly stills: PowerGradeStill[]; readonly created: PowerGradeStill | null } {
  const source = stills.find((s) => s.id === stillId);
  if (!source) {
    return { stills: [...stills], created: null };
  }
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  const created: PowerGradeStill = {
    id: `pg-custom-${stamp}-${rand}`,
    name: customName?.trim() || `${source.name} (コピー)`,
    category: source.category,
    createdAt: new Date().toISOString(),
    recipe: cloneGradeRecipe(source.recipe),
    swatches: [source.swatches[0], source.swatches[1], source.swatches[2]],
    builtIn: false,
  };
  return {
    stills: [...stills, created],
    created,
  };
}

export function mergePowerGradesWithBuiltIns(
  customCandidates: readonly PowerGradeStill[],
): PowerGradeStill[] {
  const builtIns = getBuiltInPowerGrades();
  const seen = new Set<string>(builtIns.map((s) => s.id));
  const customs: PowerGradeStill[] = [];

  for (const still of customCandidates) {
    if (still.builtIn || seen.has(still.id)) continue;
    seen.add(still.id);
    customs.push({
      ...still,
      recipe: cloneGradeRecipe(still.recipe),
      swatches: deriveGradeSwatches(still.recipe),
      builtIn: false,
    });
  }

  return [...builtIns, ...customs];
}

export function loadPowerGrades(storage?: Storage | null): PowerGradeStill[] {
  const targetStorage = storage === undefined ? resolveLutStorage() : storage;
  if (!targetStorage) {
    return getBuiltInPowerGrades();
  }
  try {
    const raw = targetStorage.getItem(POWER_GRADES_STORAGE_KEY);
    if (!raw) {
      return getBuiltInPowerGrades();
    }
    const parsed = JSON.parse(raw) as unknown;
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as { stills?: unknown }).stills)
        ? (parsed as { stills: unknown[] }).stills
        : [];
    const restored: PowerGradeStill[] = [];
    for (const item of rawList) {
      const normalized = normalizePowerGradeStill(item);
      if (normalized && !normalized.builtIn) {
        restored.push(normalized);
      }
    }
    return mergePowerGradesWithBuiltIns(restored);
  } catch {
    return getBuiltInPowerGrades();
  }
}

export function savePowerGrades(
  stills: readonly PowerGradeStill[],
  storage?: Storage | null,
): boolean {
  const targetStorage = storage === undefined ? resolveLutStorage() : storage;
  if (!targetStorage) return false;
  try {
    const customOnly = stills
      .filter((still) => !still.builtIn && !BUILTIN_STILL_IDS.has(still.id))
      .map((still) => ({
        ...still,
        builtIn: false,
      }));
    const payload = {
      format: POWER_GRADES_JSON_FORMAT,
      version: POWER_GRADES_JSON_VERSION,
      stills: customOnly,
    };
    targetStorage.setItem(POWER_GRADES_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function serializePowerGradesJson(
  stills: readonly PowerGradeStill[],
  options: { readonly includeBuiltIns?: boolean } = {},
): string {
  const includeBuiltIns = options.includeBuiltIns ?? true;
  const filtered = includeBuiltIns
    ? stills
    : stills.filter((still) => !still.builtIn && !BUILTIN_STILL_IDS.has(still.id));
  const payload = {
    format: POWER_GRADES_JSON_FORMAT,
    version: POWER_GRADES_JSON_VERSION,
    exportedAt: new Date().toISOString(),
    stills: filtered.map((still) => ({
      id: still.id,
      name: still.name,
      category: still.category,
      createdAt: still.createdAt,
      recipe: cloneGradeRecipe(still.recipe),
      swatches: [still.swatches[0], still.swatches[1], still.swatches[2]],
      builtIn: Boolean(still.builtIn),
    })),
  };
  return JSON.stringify(payload, null, 2);
}

export function parsePowerGradesJson(rawJson: string): ParsePowerGradesJsonResult {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return {
      ok: false,
      error: "JSON データが空です。有効な PowerGrades JSON を指定してください。",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      ok: false,
      error: "PowerGrades JSON の形式が正しくありません（構文エラー）。",
    };
  }

  let rawList: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    rawList = parsed;
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.stills)) {
      rawList = obj.stills;
    }
  }

  if (!rawList) {
    return {
      ok: false,
      error: "PowerGrades のスチル配列 (stills) が見つかりません。",
    };
  }

  const imported: PowerGradeStill[] = [];
  const seenIds = new Set<string>();
  for (const item of rawList) {
    const normalized = normalizePowerGradeStill(item);
    if (!normalized) continue;
    if (seenIds.has(normalized.id)) continue;
    seenIds.add(normalized.id);
    imported.push(normalized);
  }

  if (imported.length === 0) {
    return {
      ok: false,
      error: "読み込める有効な PowerGrade スチルが含まれていません。",
    };
  }

  return { ok: true, stills: imported };
}

export function mergeImportedPowerGrades(
  existing: readonly PowerGradeStill[],
  imported: readonly PowerGradeStill[],
): { readonly stills: PowerGradeStill[]; readonly addedCount: number } {
  const existingCustom = existing.filter((s) => !s.builtIn && !BUILTIN_STILL_IDS.has(s.id));
  const byId = new Map<string, PowerGradeStill>();
  for (const still of existingCustom) {
    byId.set(still.id, still);
  }

  let addedCount = 0;
  for (const item of imported) {
    if (item.builtIn || BUILTIN_STILL_IDS.has(item.id)) {
      continue;
    }
    const isNew = !byId.has(item.id);
    byId.set(item.id, {
      ...item,
      recipe: cloneGradeRecipe(item.recipe),
      swatches: deriveGradeSwatches(item.recipe),
      builtIn: false,
    });
    if (isNew) {
      addedCount += 1;
    }
  }

  return {
    stills: mergePowerGradesWithBuiltIns(Array.from(byId.values())),
    addedCount,
  };
}

// ---------------------------------------------------------------------------
// Reactive Store (localStorage-backed gallery state shared across Timeline)
// ---------------------------------------------------------------------------

export interface PowerGradesStoreState {
  readonly stills: readonly PowerGradeStill[];
  readonly pasteMask: GradePasteMask;
}

let powerGradesState: PowerGradesStoreState = {
  stills: loadPowerGrades(),
  pasteMask: { ...DEFAULT_GRADE_PASTE_MASK },
};

const powerGradesListeners = new Set<() => void>();

function emitPowerGradesState(): void {
  for (const listener of powerGradesListeners) {
    listener();
  }
}

export function getPowerGradesStoreState(): PowerGradesStoreState {
  return powerGradesState;
}

export function subscribePowerGradesStore(listener: () => void): () => void {
  powerGradesListeners.add(listener);
  return () => {
    powerGradesListeners.delete(listener);
  };
}

export function usePowerGradesStore(): PowerGradesStoreState {
  return useSyncExternalStore(
    subscribePowerGradesStore,
    getPowerGradesStoreState,
    getPowerGradesStoreState,
  );
}

export const powerGradesStoreActions = {
  addStill(still: PowerGradeStill): PowerGradeStill {
    const nextStills = mergePowerGradesWithBuiltIns([
      ...powerGradesState.stills.filter((s) => !s.builtIn),
      { ...still, builtIn: false },
    ]);
    powerGradesState = { ...powerGradesState, stills: nextStills };
    savePowerGrades(nextStills);
    emitPowerGradesState();
    return still;
  },

  deleteStill(stillId: string): boolean {
    const before = powerGradesState.stills.length;
    const nextStills = deletePowerGradeStill(powerGradesState.stills, stillId);
    if (nextStills.length === before) return false;
    powerGradesState = { ...powerGradesState, stills: nextStills };
    savePowerGrades(nextStills);
    emitPowerGradesState();
    return true;
  },

  duplicateStill(stillId: string, customName?: string): PowerGradeStill | null {
    const { stills: nextStills, created } = duplicatePowerGradeStill(
      powerGradesState.stills,
      stillId,
      customName,
    );
    if (!created) return null;
    powerGradesState = { ...powerGradesState, stills: nextStills };
    savePowerGrades(nextStills);
    emitPowerGradesState();
    return created;
  },

  importJson(rawJson: string): ParsePowerGradesJsonResult & { readonly addedCount?: number } {
    const parsed = parsePowerGradesJson(rawJson);
    if (!parsed.ok) return parsed;
    const merged = mergeImportedPowerGrades(powerGradesState.stills, parsed.stills);
    powerGradesState = { ...powerGradesState, stills: merged.stills };
    savePowerGrades(merged.stills);
    emitPowerGradesState();
    return { ok: true, stills: parsed.stills, addedCount: merged.addedCount };
  },

  setPasteMask(nextMask: GradePasteMask): void {
    powerGradesState = { ...powerGradesState, pasteMask: { ...nextMask } };
    emitPowerGradesState();
  },

  togglePasteMaskKey(key: keyof GradePasteMask): GradePasteMask {
    const currentValue =
      key === "nodes" || key === "curves"
        ? (powerGradesState.pasteMask[key] ?? true)
        : powerGradesState.pasteMask[key];
    const nextMask: GradePasteMask = {
      ...powerGradesState.pasteMask,
      [key]: !currentValue,
    };
    powerGradesState = { ...powerGradesState, pasteMask: nextMask };
    emitPowerGradesState();
    return nextMask;
  },

  hydrateFromStorage(storage?: Storage | null): PowerGradesStoreState {
    powerGradesState = {
      ...powerGradesState,
      stills: loadPowerGrades(storage),
    };
    emitPowerGradesState();
    return powerGradesState;
  },

  resetPowerGradesState(options?: { clearStorage?: boolean; storage?: Storage | null }): void {
    if (options?.clearStorage !== false) {
      const targetStorage = options?.storage === undefined ? resolveLutStorage() : options.storage;
      try {
        targetStorage?.removeItem(POWER_GRADES_STORAGE_KEY);
      } catch {
        // Ignore storage removal errors
      }
    }
    powerGradesState = {
      stills: getBuiltInPowerGrades(),
      pasteMask: { ...DEFAULT_GRADE_PASTE_MASK },
    };
    emitPowerGradesState();
  },
};
