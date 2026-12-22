import { ZERO_CLIP_ADJUSTMENT } from "../../app/studioTypes";
import type { ClipColorAdjustmentDto } from "../../generated/bindings";
import type { ColorMatchWipeState } from "../color/clipColorMatchStore";
import type { LutGradingState } from "../color/LutBrowserPanel";

export type ColorWheelId = "lift" | "gamma" | "gain";

export interface ColorWheelVector {
  /** Horizontal color balance in [-1, 1]: negative = cool blue/cyan, positive = warm orange/red */
  x: number;
  /** Vertical color balance in [-1, 1]: negative = green, positive = magenta */
  y: number;
  /** Luma master wheel offset in [-1, 1] */
  luma: number;
}

export interface ThreeWayColorWheels {
  lift: ColorWheelVector;
  gamma: ColorWheelVector;
  gain: ColorWheelVector;
}

import { type ColorCurvesSpec, normalizeColorCurvesSpec } from "./colorCurvesEngine";
import { type ColorNodeGraphSpec, cloneColorNodeGraph } from "./colorNodeGraphEngine";

export interface ColorGradeClipboard {
  sourceClipId: string;
  sourceClipName: string;
  adjustment: ClipColorAdjustmentDto;
  wheels: ThreeWayColorWheels;
  lutGrading?: LutGradingState;
  colorMatch?: ColorMatchWipeState;
  nodeGraph?: ColorNodeGraphSpec;
  colorCurves?: ColorCurvesSpec;
  copiedAtMs: number;
}

export const ZERO_WHEEL_VECTOR: ColorWheelVector = { x: 0, y: 0, luma: 0 };

export const ZERO_THREE_WAY_WHEELS: ThreeWayColorWheels = {
  lift: { ...ZERO_WHEEL_VECTOR },
  gamma: { ...ZERO_WHEEL_VECTOR },
  gain: { ...ZERO_WHEEL_VECTOR },
};

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(min, Math.min(max, val));
}

function roundTo(val: number, digits = 3): number {
  const factor = 10 ** digits;
  const rounded = Math.round(val * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function clampWheelPoint(x: number, y: number): { x: number; y: number } {
  const safeX = Number.isFinite(x) ? x : 0;
  const safeY = Number.isFinite(y) ? y : 0;
  const radius = Math.hypot(safeX, safeY);
  if (radius <= 1) {
    return { x: roundTo(safeX, 3), y: roundTo(safeY, 3) };
  }
  return {
    x: roundTo(safeX / radius, 3),
    y: roundTo(safeY / radius, 3),
  };
}

export function mapWheelsToClipAdjustment(
  wheels: ThreeWayColorWheels,
  current: ClipColorAdjustmentDto = ZERO_CLIP_ADJUSTMENT,
): ClipColorAdjustmentDto {
  const liftLuma = clamp(wheels.lift.luma, -1, 1);
  const gammaLuma = clamp(wheels.gamma.luma, -1, 1);
  const gainLuma = clamp(wheels.gain.luma, -1, 1);

  const liftPt = clampWheelPoint(wheels.lift.x, wheels.lift.y);
  const gammaPt = clampWheelPoint(wheels.gamma.x, wheels.gamma.y);
  const gainPt = clampWheelPoint(wheels.gain.x, wheels.gain.y);

  const shadows = roundTo(clamp(liftLuma, -1, 1), 2);
  const highlights = roundTo(clamp(gainLuma, -1, 1), 2);
  const exposure = roundTo(clamp(gammaLuma * 1.5 + (gainLuma + liftLuma) * 0.25, -3, 3), 2);
  const contrast = roundTo(clamp((gainLuma - liftLuma) * 0.45, -1, 1), 2);
  const temperature = roundTo(clamp(liftPt.x * 0.3 + gammaPt.x * 0.45 + gainPt.x * 0.35, -1, 1), 2);
  const tint = roundTo(clamp(liftPt.y * 0.3 + gammaPt.y * 0.45 + gainPt.y * 0.35, -1, 1), 2);

  return {
    exposure,
    contrast,
    highlights,
    shadows,
    saturation: roundTo(clamp(current.saturation ?? 0, -1, 1), 2),
    temperature,
    tint,
  };
}

export function deriveWheelsFromClipAdjustment(
  adjustment: ClipColorAdjustmentDto,
): ThreeWayColorWheels {
  const liftLuma = roundTo(clamp(adjustment.shadows ?? 0, -1, 1), 2);
  const gainLuma = roundTo(clamp(adjustment.highlights ?? 0, -1, 1), 2);
  const rawGammaLuma = ((adjustment.exposure ?? 0) - (gainLuma + liftLuma) * 0.25) / 1.5;
  const gammaLuma = roundTo(clamp(rawGammaLuma, -1, 1), 2);

  const temp = clamp(adjustment.temperature ?? 0, -1, 1);
  const tint = clamp(adjustment.tint ?? 0, -1, 1);

  // Distribute neutral reconstructed chroma smoothly across the 3 primaries so
  // temperature/tint values survive a round-trip through mapWheelsToClipAdjustment.
  const gammaPt = clampWheelPoint(temp / 1.1, tint / 1.1);
  const liftPt = clampWheelPoint(temp / 1.1, tint / 1.1);
  const gainPt = clampWheelPoint(temp / 1.1, tint / 1.1);

  return {
    lift: { x: liftPt.x, y: liftPt.y, luma: liftLuma },
    gamma: { x: gammaPt.x, y: gammaPt.y, luma: gammaLuma },
    gain: { x: gainPt.x, y: gainPt.y, luma: gainLuma },
  };
}

export function resetSingleColorWheel(
  wheels: ThreeWayColorWheels,
  wheelId: ColorWheelId,
): ThreeWayColorWheels {
  return {
    ...wheels,
    [wheelId]: { ...ZERO_WHEEL_VECTOR },
  };
}

export function createColorGradeClipboard(
  sourceClipId: string,
  sourceClipName: string,
  adjustment: ClipColorAdjustmentDto,
  wheels?: ThreeWayColorWheels,
  lutGrading?: LutGradingState,
  colorMatch?: ColorMatchWipeState,
  nodeGraph?: ColorNodeGraphSpec,
  colorCurves?: ColorCurvesSpec,
): ColorGradeClipboard {
  const clonedAdjustment: ClipColorAdjustmentDto = {
    exposure: adjustment.exposure ?? 0,
    contrast: adjustment.contrast ?? 0,
    highlights: adjustment.highlights ?? 0,
    shadows: adjustment.shadows ?? 0,
    saturation: adjustment.saturation ?? 0,
    temperature: adjustment.temperature ?? 0,
    tint: adjustment.tint ?? 0,
  };
  const resolvedWheels = wheels ?? deriveWheelsFromClipAdjustment(clonedAdjustment);
  // Normalize allBypassed to false on copy so pasting never silently disables the target clip.
  const clonedNodeGraph = nodeGraph
    ? { ...cloneColorNodeGraph(nodeGraph), allBypassed: false }
    : undefined;
  const clonedColorCurves = colorCurves ? normalizeColorCurvesSpec(colorCurves) : undefined;
  return {
    sourceClipId,
    sourceClipName,
    adjustment: clonedAdjustment,
    wheels: {
      lift: { ...resolvedWheels.lift },
      gamma: { ...resolvedWheels.gamma },
      gain: { ...resolvedWheels.gain },
    },
    ...(lutGrading ? { lutGrading: { ...lutGrading } } : {}),
    ...(colorMatch
      ? { colorMatch: { ...colorMatch, whiteBalance: { ...colorMatch.whiteBalance } } }
      : {}),
    ...(clonedNodeGraph ? { nodeGraph: clonedNodeGraph } : {}),
    ...(clonedColorCurves ? { colorCurves: clonedColorCurves } : {}),
    copiedAtMs: Date.now(),
  };
}

export function applyColorGradeClipboard(clipboard: ColorGradeClipboard): ClipColorAdjustmentDto {
  return {
    exposure: clipboard.adjustment.exposure ?? 0,
    contrast: clipboard.adjustment.contrast ?? 0,
    highlights: clipboard.adjustment.highlights ?? 0,
    shadows: clipboard.adjustment.shadows ?? 0,
    saturation: clipboard.adjustment.saturation ?? 0,
    temperature: clipboard.adjustment.temperature ?? 0,
    tint: clipboard.adjustment.tint ?? 0,
  };
}

export function isClipColorAdjustmentModified(adjustment: ClipColorAdjustmentDto): boolean {
  return (
    Math.abs(adjustment.exposure ?? 0) > 0.005 ||
    Math.abs(adjustment.contrast ?? 0) > 0.005 ||
    Math.abs(adjustment.highlights ?? 0) > 0.005 ||
    Math.abs(adjustment.shadows ?? 0) > 0.005 ||
    Math.abs(adjustment.saturation ?? 0) > 0.005 ||
    Math.abs(adjustment.temperature ?? 0) > 0.005 ||
    Math.abs(adjustment.tint ?? 0) > 0.005
  );
}
