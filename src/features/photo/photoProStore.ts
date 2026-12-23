import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { PhotoToolId } from "../../app/studioTypes";
import type { StudioStateController } from "../../app/useStudioState";
import type {
  LayerDto_Serialize,
  LayerEffectEntryDto,
  LayerEffectKindDto,
  LayerTransformDto,
  ProjectSnapshotDto_Serialize,
  ShapeLayerSpecDto_Serialize,
  TextLayerSpecDto_Serialize,
} from "../../generated/bindings";
import {
  applyAutoWbToConfig,
  type ColorMatchWipeConfig,
  type ReferenceShotProfile,
  registerReferenceShotInConfig,
  updateWipeSettingsInConfig,
  type WhiteBalanceMode,
} from "../color/ColorMatchWipePanel";
import {
  type ColorMatchWipeState,
  clampColorMatchStrength,
  cloneColorMatchWipeState,
  createDefaultColorMatchWipeState,
  hasActiveColorMatchWipe,
  mergeColorMatchPanelConfig,
  normalizeColorMatchWipeState,
  type PersistedColorMatchWipePayloadEntry,
  serializeColorMatchWipeStateForStorage,
} from "../color/clipColorMatchStore";
import {
  deserializeCustomLutsFromStorage,
  normalizeLutGradingState,
  resolveLutStorage,
  serializeCustomLutsForStorage,
} from "../color/clipLutStore";
import {
  applyImportedCubeText,
  clampLutIntensity,
  createDefaultLutGradingState,
  type LutGradingState,
  type LutImportOutcome,
} from "../color/LutBrowserPanel";
import { type ParsedLut, resolveActiveLut } from "../color/lutCubeEngine";
import {
  createDefaultHslMixerState,
  createDefaultLevelsState,
  HSL_COLOR_BANDS,
  type HslMixerState,
  type LevelsState,
  normalizeHslAdjustment,
  normalizeLevelsChannel,
} from "../inspector/PhotoLevelsHslPanel";
import { createDefaultToneCurve, type ToneCurveState } from "../inspector/toneCurveMath";
import {
  applyBlendIfPreset as applyBlendIfPresetToConfig,
  type BlendIfConfig,
  type BlendIfPresetId,
  cloneBlendIfConfig,
  createDefaultBlendIfConfig,
  hasActiveBlendIf,
  normalizeBlendIfConfig,
  resetBlendIfConfig,
  toggleBlendIfEnabled,
} from "./blendIfEngine";
import type { CanvasExtensionFillConfig } from "./canvasSizeEngine";
import {
  CROP_ASPECT_PRESETS,
  CROP_GUIDE_OVERLAYS,
  type CropAspectPresetId,
  type CropGuideOverlay,
  type CropStraightenConfig,
  clampStraightenDeg,
  cloneCropStraightenConfig,
  createDefaultCropStraightenConfig,
  hasActiveCropStraighten,
  normalizeRotate90Steps,
  resetCropStraightenConfig,
} from "./cropStraightenEngine";
import {
  applyGroundReflectionPreset as applyGroundReflectionPresetToConfig,
  cloneGroundReflectionConfig,
  createDefaultGroundReflectionConfig,
  type GroundReflectionConfig,
  type GroundReflectionPresetId,
  hasActiveGroundReflection,
  normalizeGroundReflectionConfig,
  resetGroundReflectionConfig,
  toggleGroundReflectionBypass as toggleGroundReflectionBypassInConfig,
  toggleGroundReflectionEnabled as toggleGroundReflectionEnabledInConfig,
} from "./groundReflectionEngine";
import {
  applyLayerStylePreset,
  cloneLayerStyleConfig,
  countEnabledLayerStyles,
  createDefaultLayerStyleConfig,
  hasActiveLayerStyles,
  type LayerBevelStyle,
  type LayerStrokePosition,
  type LayerStyleBlendMode,
  type LayerStyleConfig,
  type LayerStyleKey,
  type LayerStylePresetId,
  toggleLayerStyleEffect,
  toggleLayerStyleMaster,
  updateLayerStyleEffect,
} from "./layerStylesEngine";
import {
  cloneLensPerspectiveConfig,
  createDefaultLensPerspectiveConfig,
  hasActiveLensPerspective,
  type LensPerspectiveConfig,
  normalizeLensPerspectiveConfig,
  resetLensPerspectiveConfig,
} from "./lensPerspectiveEngine";
import {
  appendLiquifyStroke as appendLiquifyStrokeToConfig,
  applyLiquifyPreset as applyLiquifyPresetToConfig,
  cloneLiquifyConfig,
  createDefaultLiquifyConfig,
  hasActiveLiquify,
  type LiquifyConfig,
  type LiquifyPresetId,
  type LiquifyStroke,
  normalizeLiquifyConfig,
  resetLiquifyConfig,
  toggleLiquifyEnabled,
  undoLastLiquifyStroke as undoLastLiquifyStrokeInConfig,
} from "./liquifyWarpEngine";
import {
  applyMagicWandPreset as applyMagicWandPresetToConfig,
  cloneMagicWandConfig,
  createDefaultMagicWandConfig,
  type MagicWandConfig,
  type MagicWandPresetId,
  type MagicWandPreviewSample,
  resetMagicWandConfig,
  sanitizeMagicWandConfig,
} from "./magicWandRefineEngine";
import {
  addPenCutoutPoint as addPenCutoutPointToConfig,
  applyPenCutoutPreset as applyPenCutoutPresetToConfig,
  clonePenCutoutConfig,
  closePenCutoutPath as closePenCutoutPathInConfig,
  createDefaultPenCutoutConfig,
  hasActivePenCutout,
  insertPenCutoutPointOnNearestEdge as insertPenCutoutPointInConfig,
  normalizePenCutoutConfig,
  type PenCutoutConfig,
  type PenCutoutPoint,
  type PenCutoutPresetId,
  removeLastPenCutoutPoint as removeLastPenCutoutPointInConfig,
  removePenCutoutPoint as removePenCutoutPointInConfig,
  reopenPenCutoutPath as reopenPenCutoutPathInConfig,
  resetPenCutoutConfig,
  togglePenCutoutBypass as togglePenCutoutBypassInConfig,
  togglePenCutoutEnabled as togglePenCutoutEnabledInConfig,
  updatePenCutoutPoint as updatePenCutoutPointInConfig,
} from "./penCutoutEngine";
import {
  applyPerspectiveWarpPreset as applyPerspectiveWarpPresetToConfig,
  clonePerspectiveWarpConfig,
  createDefaultPerspectiveWarpConfig,
  hasActivePerspectiveWarp,
  normalizePerspectiveWarpConfig,
  type PerspectiveCornerIndex,
  type PerspectivePoint2D,
  type PerspectiveWarpConfig,
  type PerspectiveWarpPresetId,
  resetPerspectiveWarpConfig,
  togglePerspectiveWarpBypass as togglePerspectiveWarpBypassInConfig,
  togglePerspectiveWarpEnabled as togglePerspectiveWarpEnabledInConfig,
  updatePerspectiveWarpCorner as updatePerspectiveWarpCornerInConfig,
  updatePerspectiveWarpKeystone as updatePerspectiveWarpKeystoneInConfig,
} from "./perspectiveWarpEngine";
import type { PhotoErrorDiagnostic } from "./photoErrorDiagnostics";
import {
  DEFAULT_LAYER_MASK_DISPLAY_STATE,
  type LayerMaskDisplayState,
} from "./photoLayerMaskEngine";
import {
  type BrushStrokeRecord,
  clampBrushSettings,
  clampFeatherPx,
  type SampledPixelColor,
  type SelectionRegion,
  type SelectionShape,
} from "./selectionGeometry";
import {
  addSmartFilter,
  createEmptySmartFilterStack,
  duplicateSmartFilter,
  moveSmartFilter,
  normalizeSmartFilterStack,
  removeSmartFilter,
  reorderSmartFilter,
  resetSmartFilterEntry,
  type SmartFilterEntry,
  type SmartFilterKind,
  type SmartFilterStack,
  setSmartFilterStackBypass,
  toggleSmartFilterEnabled,
  updateSmartFilterEntry,
} from "./smartFilterMath";
import {
  addAnchorToPath,
  createFreehandLassoSelection,
  createPolygonalLassoSelection,
  createVectorAnchor,
  createVectorPenPath,
  flattenVectorPenPath,
  type LassoSelectionMode,
  type LassoSelectionPath,
  moveAnchorInPath,
  type PathFillRule,
  type Point2D,
  polygonToSvgD,
  rasterizePathSelectionMask,
  removeAnchorFromPath,
  toggleVectorPathClosed,
  updateAnchorHandlesInPath,
  type VectorAnchorPoint,
  type VectorPenPath,
  vectorPenPathToSvgD,
} from "./vectorPathMath";

export type ExtendedPhotoToolId =
  | PhotoToolId
  | "brush"
  | "mask"
  | "marquee"
  | "pen"
  | "lasso"
  | "polygonal_lasso"
  | "magic_wand"
  | "shape"
  | "healing"
  | "clone";

export type VectorPathSelectionSource = "pen" | "lasso" | "polygonal_lasso";

export interface DraftLassoState {
  mode: LassoSelectionMode;
  points: Point2D[];
}

export interface PathSelectionMaskState {
  source: VectorPathSelectionSource;
  width: number;
  height: number;
  featherPx: number;
  fillRule: PathFillRule;
  alphaMask: Uint8Array;
  svgPathD: string;
  bounds: { x: number; y: number; width: number; height: number };
}

export interface RetouchPoint {
  x: number;
  y: number;
}

export interface SpotHealingPatchRecord {
  id: string;
  points: RetouchPoint[];
  radiusPx: number;
  opacity: number;
  hardness: number;
  sampleRingMultiplier?: number;
  clipSelection: SelectionRegion | null;
}

export interface CloneStampSource {
  x: number;
  y: number;
}

export interface CloneStampStrokeRecord {
  id: string;
  sourceOrigin: CloneStampSource;
  destOrigin: RetouchPoint;
  points: RetouchPoint[];
  radiusPx: number;
  opacity: number;
  hardness: number;
  clipSelection: SelectionRegion | null;
}

export type RulerGuideAxis = "h" | "v";

export interface RulerGuideLine {
  id: string;
  axis: RulerGuideAxis;
  positionPx: number;
}

export const DEFAULT_LAYER_TRANSFORM: LayerTransformDto = {
  offsetX: 0,
  offsetY: 0,
  scaleX: 1,
  scaleY: 1,
  rotationDeg: 0,
  flipX: false,
  flipY: false,
};

export const DEFAULT_TEXT_SPEC: TextLayerSpecDto_Serialize = {
  text: "新規タイトル",
  fontFamily: "Noto Sans JP",
  fontSize: 64,
  colorHex: "#f4f6fa",
  align: "center",
  lineHeight: 1.2,
  outlineColorHex: "#141518",
  outlineWidth: 2,
};

export const DEFAULT_SHAPE_SPEC: ShapeLayerSpecDto_Serialize = {
  kind: "rounded_rect",
  fillHex: "#4b8df8",
  strokeHex: "#e6e8ec",
  strokeWidth: 2,
  cornerRadius: 18,
};

export interface PendingLayerAttachment {
  baselineLayerIds: string[];
  textSpec?: TextLayerSpecDto_Serialize;
  shapeSpec?: ShapeLayerSpecDto_Serialize;
  transform?: LayerTransformDto;
  effects?: LayerEffectEntryDto[];
}

export interface LayerSelectionMaskOverlay {
  readonly width: number;
  readonly height: number;
  readonly alphaMask: Uint8Array;
  readonly sourceChannelId?: string;
  readonly sourceChannelName?: string;
}

export interface PhotoProState {
  extendedTool: Exclude<ExtendedPhotoToolId, PhotoToolId> | null;
  marqueeShape: SelectionShape;
  marqueeFeatherPx: number;
  selection: SelectionRegion | null;
  draftPenPath: VectorPenPath | null;
  committedPenPath: VectorPenPath | null;
  draftLasso: DraftLassoState | null;
  committedLasso: LassoSelectionPath | null;
  pathFeatherPx: number;
  pathFillRule: PathFillRule;
  pathSelectionMask: PathSelectionMaskState | null;
  sampledColor: SampledPixelColor | null;
  foregroundHex: string;
  backgroundHex: string;
  brushRadiusPx: number;
  brushOpacity: number;
  brushHardness: number;
  maskMode: "mask_hide" | "mask_reveal";
  layerMaskOptions: Record<string, LayerMaskDisplayState>;
  layerSelectionMasks: Record<string, LayerSelectionMaskOverlay>;
  strokes: BrushStrokeRecord[];
  healingPatches: SpotHealingPatchRecord[];
  cloneStrokes: CloneStampStrokeRecord[];
  cloneSource: CloneStampSource | null;
  guides: RulerGuideLine[];
  textDraft: TextLayerSpecDto_Serialize;
  shapeDraft: ShapeLayerSpecDto_Serialize;
  toneCurve: ToneCurveState;
  levels: LevelsState;
  hslMixer: HslMixerState;
  levelsByProject: Record<string, LevelsState>;
  hslMixerByProject: Record<string, HslMixerState>;
  smartFilters: SmartFilterStack;
  smartFiltersByProject: Record<string, SmartFilterStack>;
  lutGrading: LutGradingState;
  lutGradingByProject: Record<string, LutGradingState>;
  customLuts: ParsedLut[];
  lutImportError: string | null;
  cropStraighten: CropStraightenConfig;
  cropStraightenByProject: Record<string, CropStraightenConfig>;
  lensPerspective: LensPerspectiveConfig;
  lensPerspectiveByProject: Record<string, LensPerspectiveConfig>;
  magicWand: MagicWandConfig;
  magicWandByProject: Record<string, MagicWandConfig>;
  magicWandSeedPickActive: boolean;
  magicWandPreviewSample: MagicWandPreviewSample | null;
  colorMatchWipe: ColorMatchWipeState;
  colorMatchWipeByProject: Record<string, ColorMatchWipeState>;
  canvasExtensionFillByProject: Record<string, CanvasExtensionFillConfig>;
  layerTransforms: Record<string, LayerTransformDto>;
  layerEffects: Record<string, LayerEffectEntryDto[]>;
  layerStyles: Record<string, LayerStyleConfig>;
  copiedLayerStyle: LayerStyleConfig | null;
  layerLiquify: Record<string, LiquifyConfig>;
  layerLiquifyByProject: Record<string, Record<string, LiquifyConfig>>;
  layerPerspectiveWarp: Record<string, PerspectiveWarpConfig>;
  layerPerspectiveWarpByProject: Record<string, Record<string, PerspectiveWarpConfig>>;
  perspectiveWarpEditActive: boolean;
  layerPenCutout: Record<string, PenCutoutConfig>;
  layerPenCutoutByProject: Record<string, Record<string, PenCutoutConfig>>;
  penCutoutEditActive: boolean;
  layerGroundReflection: Record<string, GroundReflectionConfig>;
  layerGroundReflectionByProject: Record<string, Record<string, GroundReflectionConfig>>;
  layerBlendIf: Record<string, BlendIfConfig>;
  layerBlendIfByProject: Record<string, Record<string, BlendIfConfig>>;
  layerTextSpecs: Record<string, TextLayerSpecDto_Serialize>;
  layerShapeSpecs: Record<string, ShapeLayerSpecDto_Serialize>;
  removedLayerIds: Record<string, true>;
  tauriSnapshotOverride: ProjectSnapshotDto_Serialize | null;
  pendingAttachment: PendingLayerAttachment | null;
  previewDiagnostic: PhotoErrorDiagnostic | null;
  histogramDiagnostic: PhotoErrorDiagnostic | null;
  eyedropperDiagnostic: PhotoErrorDiagnostic | null;
  exportDiagnostic: PhotoErrorDiagnostic | null;
  previewReloadNonce: number;
}

const PHOTO_LUT_STORAGE_KEY = "shitateya.photo.lutGrading.v1";
const PHOTO_LAYER_STYLES_STORAGE_KEY = "shitateya.photo.layerStyles.v1";
const PHOTO_CROP_STRAIGHTEN_STORAGE_KEY = "shitateya.photo.cropStraighten.v1";
const PHOTO_LENS_PERSPECTIVE_STORAGE_KEY = "shitateya.photo.lensPerspective.v1";
const PHOTO_MAGIC_WAND_STORAGE_KEY = "shitateya.photo.magicWand.v1";
const PHOTO_COLOR_MATCH_WIPE_STORAGE_KEY = "shitateya.photo.colorMatchWipe.v1";
const PHOTO_LEVELS_HSL_STORAGE_KEY = "shitateya.photo.levelsHsl.v1";
const PHOTO_LIQUIFY_STORAGE_KEY = "shitateya.photo.liquify.v1";
export const PHOTO_PERSPECTIVE_WARP_STORAGE_KEY = "shitateya.photo.perspectiveWarp.v1";
export const PHOTO_PEN_CUTOUT_STORAGE_KEY = "shitateya.photo.penCutout.v1";
export const PHOTO_GROUND_REFLECTION_STORAGE_KEY = "shitateya.photo.groundReflection.v1";
export const PHOTO_SMART_FILTERS_STORAGE_KEY = "shitateya.photo.smartFilters.v1";
const PHOTO_BLEND_IF_STORAGE_KEY = "shitateya.photo.blendIf.v1";

const VALID_CROP_ASPECT_PRESETS = new Set<CropAspectPresetId>(
  CROP_ASPECT_PRESETS.map((preset) => preset.id),
);
const VALID_CROP_GUIDE_OVERLAYS = new Set<CropGuideOverlay>(
  CROP_GUIDE_OVERLAYS.map((overlay) => overlay.id),
);

const VALID_LAYER_STYLE_BLEND_MODES = new Set<LayerStyleBlendMode>([
  "normal",
  "multiply",
  "screen",
  "overlay",
]);
const VALID_LAYER_STROKE_POSITIONS = new Set<LayerStrokePosition>(["outside", "center", "inside"]);
const VALID_LAYER_BEVEL_STYLES = new Set<LayerBevelStyle>(["inner", "outer", "emboss"]);

interface PersistedPhotoLayerStylesPayload {
  layerStyles?: Record<string, unknown>;
  copiedLayerStyle?: unknown;
}

function asFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asNonEmptyString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : fallback;
}

function asStyleBlendMode(value: unknown, fallback: LayerStyleBlendMode): LayerStyleBlendMode {
  return typeof value === "string" &&
    VALID_LAYER_STYLE_BLEND_MODES.has(value as LayerStyleBlendMode)
    ? (value as LayerStyleBlendMode)
    : fallback;
}

function asStrokePosition(value: unknown, fallback: LayerStrokePosition): LayerStrokePosition {
  return typeof value === "string" && VALID_LAYER_STROKE_POSITIONS.has(value as LayerStrokePosition)
    ? (value as LayerStrokePosition)
    : fallback;
}

function asBevelStyle(value: unknown, fallback: LayerBevelStyle): LayerBevelStyle {
  return typeof value === "string" && VALID_LAYER_BEVEL_STYLES.has(value as LayerBevelStyle)
    ? (value as LayerBevelStyle)
    : fallback;
}

export function normalizeLayerStyleConfig(raw: unknown): LayerStyleConfig {
  const defaults = createDefaultLayerStyleConfig();
  if (!raw || typeof raw !== "object") {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const ds = (obj.dropShadow && typeof obj.dropShadow === "object" ? obj.dropShadow : {}) as Record<
    string,
    unknown
  >;
  const st = (obj.stroke && typeof obj.stroke === "object" ? obj.stroke : {}) as Record<
    string,
    unknown
  >;
  const og = (obj.outerGlow && typeof obj.outerGlow === "object" ? obj.outerGlow : {}) as Record<
    string,
    unknown
  >;
  const co = (
    obj.colorOverlay && typeof obj.colorOverlay === "object" ? obj.colorOverlay : {}
  ) as Record<string, unknown>;
  const go = (
    obj.gradientOverlay && typeof obj.gradientOverlay === "object" ? obj.gradientOverlay : {}
  ) as Record<string, unknown>;
  const bv = (
    obj.bevelEmboss && typeof obj.bevelEmboss === "object" ? obj.bevelEmboss : {}
  ) as Record<string, unknown>;

  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : defaults.enabled,
    dropShadow: {
      enabled: typeof ds.enabled === "boolean" ? ds.enabled : defaults.dropShadow.enabled,
      colorHex: asNonEmptyString(ds.colorHex, defaults.dropShadow.colorHex),
      opacity: asFiniteNumber(ds.opacity, defaults.dropShadow.opacity),
      angleDeg: asFiniteNumber(ds.angleDeg, defaults.dropShadow.angleDeg),
      distancePx: asFiniteNumber(ds.distancePx, defaults.dropShadow.distancePx),
      spreadPct: asFiniteNumber(ds.spreadPct, defaults.dropShadow.spreadPct),
      blurPx: asFiniteNumber(ds.blurPx, defaults.dropShadow.blurPx),
    },
    stroke: {
      enabled: typeof st.enabled === "boolean" ? st.enabled : defaults.stroke.enabled,
      colorHex: asNonEmptyString(st.colorHex, defaults.stroke.colorHex),
      opacity: asFiniteNumber(st.opacity, defaults.stroke.opacity),
      sizePx: asFiniteNumber(st.sizePx, defaults.stroke.sizePx),
      position: asStrokePosition(st.position, defaults.stroke.position),
    },
    outerGlow: {
      enabled: typeof og.enabled === "boolean" ? og.enabled : defaults.outerGlow.enabled,
      colorHex: asNonEmptyString(og.colorHex, defaults.outerGlow.colorHex),
      opacity: asFiniteNumber(og.opacity, defaults.outerGlow.opacity),
      spreadPct: asFiniteNumber(og.spreadPct, defaults.outerGlow.spreadPct),
      blurPx: asFiniteNumber(og.blurPx, defaults.outerGlow.blurPx),
    },
    colorOverlay: {
      enabled: typeof co.enabled === "boolean" ? co.enabled : defaults.colorOverlay.enabled,
      colorHex: asNonEmptyString(co.colorHex, defaults.colorOverlay.colorHex),
      opacity: asFiniteNumber(co.opacity, defaults.colorOverlay.opacity),
      blendMode: asStyleBlendMode(co.blendMode, defaults.colorOverlay.blendMode),
    },
    gradientOverlay: {
      enabled: typeof go.enabled === "boolean" ? go.enabled : defaults.gradientOverlay.enabled,
      startHex: asNonEmptyString(go.startHex, defaults.gradientOverlay.startHex),
      endHex: asNonEmptyString(go.endHex, defaults.gradientOverlay.endHex),
      angleDeg: asFiniteNumber(go.angleDeg, defaults.gradientOverlay.angleDeg),
      opacity: asFiniteNumber(go.opacity, defaults.gradientOverlay.opacity),
      blendMode: asStyleBlendMode(go.blendMode, defaults.gradientOverlay.blendMode),
    },
    bevelEmboss: {
      enabled: typeof bv.enabled === "boolean" ? bv.enabled : defaults.bevelEmboss.enabled,
      depthPx: asFiniteNumber(bv.depthPx, defaults.bevelEmboss.depthPx),
      angleDeg: asFiniteNumber(bv.angleDeg, defaults.bevelEmboss.angleDeg),
      highlightOpacity: asFiniteNumber(bv.highlightOpacity, defaults.bevelEmboss.highlightOpacity),
      shadowOpacity: asFiniteNumber(bv.shadowOpacity, defaults.bevelEmboss.shadowOpacity),
      style: asBevelStyle(bv.style, defaults.bevelEmboss.style),
    },
  };
}

function readPersistedPhotoLayerStylesState(): {
  layerStyles: Record<string, LayerStyleConfig>;
  copiedLayerStyle: LayerStyleConfig | null;
} {
  const storage = resolveLutStorage();
  if (!storage) {
    return { layerStyles: {}, copiedLayerStyle: null };
  }
  try {
    const raw = storage.getItem(PHOTO_LAYER_STYLES_STORAGE_KEY);
    if (!raw) {
      return { layerStyles: {}, copiedLayerStyle: null };
    }
    const parsed = JSON.parse(raw) as PersistedPhotoLayerStylesPayload;
    const layerStyles: Record<string, LayerStyleConfig> = {};
    if (parsed?.layerStyles && typeof parsed.layerStyles === "object") {
      for (const [layerId, entry] of Object.entries(parsed.layerStyles)) {
        if (layerId) {
          layerStyles[layerId] = normalizeLayerStyleConfig(entry);
        }
      }
    }
    const copiedLayerStyle =
      parsed?.copiedLayerStyle && typeof parsed.copiedLayerStyle === "object"
        ? normalizeLayerStyleConfig(parsed.copiedLayerStyle)
        : null;
    return { layerStyles, copiedLayerStyle };
  } catch {
    return { layerStyles: {}, copiedLayerStyle: null };
  }
}

function writePersistedPhotoLayerStylesState(current: PhotoProState): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    const payload = {
      layerStyles: current.layerStyles,
      copiedLayerStyle: current.copiedLayerStyle,
    };
    storage.setItem(PHOTO_LAYER_STYLES_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function clearPersistedPhotoLayerStylesState(): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    storage.removeItem(PHOTO_LAYER_STYLES_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

interface PersistedPhotoLiquifyPayload {
  layerLiquify?: Record<string, unknown>;
  layerLiquifyByProject?: Record<string, Record<string, unknown>>;
}

function readPersistedPhotoLiquifyState(): {
  layerLiquify: Record<string, LiquifyConfig>;
  layerLiquifyByProject: Record<string, Record<string, LiquifyConfig>>;
} {
  const storage = resolveLutStorage();
  if (!storage) {
    return { layerLiquify: {}, layerLiquifyByProject: {} };
  }
  try {
    const raw = storage.getItem(PHOTO_LIQUIFY_STORAGE_KEY);
    if (!raw) {
      return { layerLiquify: {}, layerLiquifyByProject: {} };
    }
    const parsed = JSON.parse(raw) as PersistedPhotoLiquifyPayload;
    const layerLiquify: Record<string, LiquifyConfig> = {};
    if (parsed?.layerLiquify && typeof parsed.layerLiquify === "object") {
      for (const [layerId, entry] of Object.entries(parsed.layerLiquify)) {
        if (layerId) {
          layerLiquify[layerId] = normalizeLiquifyConfig(entry);
        }
      }
    }
    const layerLiquifyByProject: Record<string, Record<string, LiquifyConfig>> = {};
    if (parsed?.layerLiquifyByProject && typeof parsed.layerLiquifyByProject === "object") {
      for (const [projectId, layerMap] of Object.entries(parsed.layerLiquifyByProject)) {
        if (!projectId || !layerMap || typeof layerMap !== "object") continue;
        const normalizedMap: Record<string, LiquifyConfig> = {};
        for (const [layerId, entry] of Object.entries(layerMap)) {
          if (layerId) {
            normalizedMap[layerId] = normalizeLiquifyConfig(entry);
          }
        }
        layerLiquifyByProject[projectId] = normalizedMap;
      }
    }
    return { layerLiquify, layerLiquifyByProject };
  } catch {
    return { layerLiquify: {}, layerLiquifyByProject: {} };
  }
}

function writePersistedPhotoLiquifyState(current: PhotoProState): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    const payload = {
      layerLiquify: current.layerLiquify,
      layerLiquifyByProject: current.layerLiquifyByProject,
    };
    storage.setItem(PHOTO_LIQUIFY_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function clearPersistedPhotoLiquifyState(): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    storage.removeItem(PHOTO_LIQUIFY_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

interface PersistedPhotoPerspectiveWarpPayload {
  layerPerspectiveWarp?: Record<string, unknown>;
  layerPerspectiveWarpByProject?: Record<string, Record<string, unknown>>;
}

function readPersistedPhotoPerspectiveWarpState(): {
  layerPerspectiveWarp: Record<string, PerspectiveWarpConfig>;
  layerPerspectiveWarpByProject: Record<string, Record<string, PerspectiveWarpConfig>>;
} {
  const storage = resolveLutStorage();
  if (!storage) {
    return { layerPerspectiveWarp: {}, layerPerspectiveWarpByProject: {} };
  }
  try {
    const raw = storage.getItem(PHOTO_PERSPECTIVE_WARP_STORAGE_KEY);
    if (!raw) {
      return { layerPerspectiveWarp: {}, layerPerspectiveWarpByProject: {} };
    }
    const parsed = JSON.parse(raw) as PersistedPhotoPerspectiveWarpPayload;
    const layerPerspectiveWarp: Record<string, PerspectiveWarpConfig> = {};
    if (parsed?.layerPerspectiveWarp && typeof parsed.layerPerspectiveWarp === "object") {
      for (const [layerId, entry] of Object.entries(parsed.layerPerspectiveWarp)) {
        if (layerId) {
          layerPerspectiveWarp[layerId] = normalizePerspectiveWarpConfig(entry);
        }
      }
    }
    const layerPerspectiveWarpByProject: Record<string, Record<string, PerspectiveWarpConfig>> = {};
    if (
      parsed?.layerPerspectiveWarpByProject &&
      typeof parsed.layerPerspectiveWarpByProject === "object"
    ) {
      for (const [projectId, layerMap] of Object.entries(parsed.layerPerspectiveWarpByProject)) {
        if (!projectId || !layerMap || typeof layerMap !== "object") continue;
        const normalizedMap: Record<string, PerspectiveWarpConfig> = {};
        for (const [layerId, entry] of Object.entries(layerMap)) {
          if (layerId) {
            normalizedMap[layerId] = normalizePerspectiveWarpConfig(entry);
          }
        }
        layerPerspectiveWarpByProject[projectId] = normalizedMap;
      }
    }
    return { layerPerspectiveWarp, layerPerspectiveWarpByProject };
  } catch {
    return { layerPerspectiveWarp: {}, layerPerspectiveWarpByProject: {} };
  }
}

function writePersistedPhotoPerspectiveWarpState(current: PhotoProState): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    const payload = {
      layerPerspectiveWarp: current.layerPerspectiveWarp,
      layerPerspectiveWarpByProject: current.layerPerspectiveWarpByProject,
    };
    storage.setItem(PHOTO_PERSPECTIVE_WARP_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function clearPersistedPhotoPerspectiveWarpState(): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    storage.removeItem(PHOTO_PERSPECTIVE_WARP_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

interface PersistedPhotoPenCutoutPayload {
  layerPenCutout?: Record<string, unknown>;
  layerPenCutoutByProject?: Record<string, Record<string, unknown>>;
}

function readPersistedPhotoPenCutoutState(): {
  layerPenCutout: Record<string, PenCutoutConfig>;
  layerPenCutoutByProject: Record<string, Record<string, PenCutoutConfig>>;
} {
  const storage = resolveLutStorage();
  if (!storage) {
    return { layerPenCutout: {}, layerPenCutoutByProject: {} };
  }
  try {
    const raw = storage.getItem(PHOTO_PEN_CUTOUT_STORAGE_KEY);
    if (!raw) {
      return { layerPenCutout: {}, layerPenCutoutByProject: {} };
    }
    const parsed = JSON.parse(raw) as PersistedPhotoPenCutoutPayload;
    const layerPenCutout: Record<string, PenCutoutConfig> = {};
    if (parsed?.layerPenCutout && typeof parsed.layerPenCutout === "object") {
      for (const [layerId, entry] of Object.entries(parsed.layerPenCutout)) {
        if (layerId) {
          layerPenCutout[layerId] = normalizePenCutoutConfig(entry);
        }
      }
    }
    const layerPenCutoutByProject: Record<string, Record<string, PenCutoutConfig>> = {};
    if (parsed?.layerPenCutoutByProject && typeof parsed.layerPenCutoutByProject === "object") {
      for (const [projectId, layerMap] of Object.entries(parsed.layerPenCutoutByProject)) {
        if (!projectId || !layerMap || typeof layerMap !== "object") continue;
        const normalizedMap: Record<string, PenCutoutConfig> = {};
        for (const [layerId, entry] of Object.entries(layerMap)) {
          if (layerId) {
            normalizedMap[layerId] = normalizePenCutoutConfig(entry);
          }
        }
        layerPenCutoutByProject[projectId] = normalizedMap;
      }
    }
    return { layerPenCutout, layerPenCutoutByProject };
  } catch {
    return { layerPenCutout: {}, layerPenCutoutByProject: {} };
  }
}

function writePersistedPhotoPenCutoutState(current: PhotoProState): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    const payload = {
      layerPenCutout: current.layerPenCutout,
      layerPenCutoutByProject: current.layerPenCutoutByProject,
    };
    storage.setItem(PHOTO_PEN_CUTOUT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function clearPersistedPhotoPenCutoutState(): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    storage.removeItem(PHOTO_PEN_CUTOUT_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

interface PersistedPhotoGroundReflectionPayload {
  layerGroundReflection?: Record<string, unknown>;
  layerGroundReflectionByProject?: Record<string, Record<string, unknown>>;
}

function readPersistedPhotoGroundReflectionState(): {
  layerGroundReflection: Record<string, GroundReflectionConfig>;
  layerGroundReflectionByProject: Record<string, Record<string, GroundReflectionConfig>>;
} {
  const storage = resolveLutStorage();
  if (!storage) {
    return { layerGroundReflection: {}, layerGroundReflectionByProject: {} };
  }
  try {
    const raw = storage.getItem(PHOTO_GROUND_REFLECTION_STORAGE_KEY);
    if (!raw) {
      return { layerGroundReflection: {}, layerGroundReflectionByProject: {} };
    }
    const parsed = JSON.parse(raw) as PersistedPhotoGroundReflectionPayload;
    const layerGroundReflection: Record<string, GroundReflectionConfig> = {};
    if (parsed?.layerGroundReflection && typeof parsed.layerGroundReflection === "object") {
      for (const [layerId, entry] of Object.entries(parsed.layerGroundReflection)) {
        if (layerId) {
          layerGroundReflection[layerId] = normalizeGroundReflectionConfig(entry);
        }
      }
    }
    const layerGroundReflectionByProject: Record<
      string,
      Record<string, GroundReflectionConfig>
    > = {};
    if (
      parsed?.layerGroundReflectionByProject &&
      typeof parsed.layerGroundReflectionByProject === "object"
    ) {
      for (const [projectId, layerMap] of Object.entries(parsed.layerGroundReflectionByProject)) {
        if (!projectId || !layerMap || typeof layerMap !== "object") continue;
        const normalizedMap: Record<string, GroundReflectionConfig> = {};
        for (const [layerId, entry] of Object.entries(layerMap)) {
          if (layerId) {
            normalizedMap[layerId] = normalizeGroundReflectionConfig(entry);
          }
        }
        layerGroundReflectionByProject[projectId] = normalizedMap;
      }
    }
    return { layerGroundReflection, layerGroundReflectionByProject };
  } catch {
    return { layerGroundReflection: {}, layerGroundReflectionByProject: {} };
  }
}

function writePersistedPhotoGroundReflectionState(current: PhotoProState): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    const payload = {
      layerGroundReflection: current.layerGroundReflection,
      layerGroundReflectionByProject: current.layerGroundReflectionByProject,
    };
    storage.setItem(PHOTO_GROUND_REFLECTION_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function clearPersistedPhotoGroundReflectionState(): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    storage.removeItem(PHOTO_GROUND_REFLECTION_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

interface PersistedPhotoBlendIfPayload {
  layerBlendIf?: Record<string, unknown>;
  layerBlendIfByProject?: Record<string, Record<string, unknown>>;
}

function readPersistedPhotoBlendIfState(): {
  layerBlendIf: Record<string, BlendIfConfig>;
  layerBlendIfByProject: Record<string, Record<string, BlendIfConfig>>;
} {
  const storage = resolveLutStorage();
  if (!storage) {
    return { layerBlendIf: {}, layerBlendIfByProject: {} };
  }
  try {
    const raw = storage.getItem(PHOTO_BLEND_IF_STORAGE_KEY);
    if (!raw) {
      return { layerBlendIf: {}, layerBlendIfByProject: {} };
    }
    const parsed = JSON.parse(raw) as PersistedPhotoBlendIfPayload;
    const layerBlendIf: Record<string, BlendIfConfig> = {};
    if (parsed?.layerBlendIf && typeof parsed.layerBlendIf === "object") {
      for (const [layerId, entry] of Object.entries(parsed.layerBlendIf)) {
        if (layerId) {
          layerBlendIf[layerId] = normalizeBlendIfConfig(entry);
        }
      }
    }
    const layerBlendIfByProject: Record<string, Record<string, BlendIfConfig>> = {};
    if (parsed?.layerBlendIfByProject && typeof parsed.layerBlendIfByProject === "object") {
      for (const [projectId, layerMap] of Object.entries(parsed.layerBlendIfByProject)) {
        if (!projectId || !layerMap || typeof layerMap !== "object") continue;
        const normalizedMap: Record<string, BlendIfConfig> = {};
        for (const [layerId, entry] of Object.entries(layerMap)) {
          if (layerId) {
            normalizedMap[layerId] = normalizeBlendIfConfig(entry);
          }
        }
        layerBlendIfByProject[projectId] = normalizedMap;
      }
    }
    return { layerBlendIf, layerBlendIfByProject };
  } catch {
    return { layerBlendIf: {}, layerBlendIfByProject: {} };
  }
}

function writePersistedPhotoBlendIfState(current: PhotoProState): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    const payload = {
      layerBlendIf: current.layerBlendIf,
      layerBlendIfByProject: current.layerBlendIfByProject,
    };
    storage.setItem(PHOTO_BLEND_IF_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function clearPersistedPhotoBlendIfState(): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    storage.removeItem(PHOTO_BLEND_IF_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

interface PersistedPhotoLutPayload {
  lutGrading?: unknown;
  lutGradingByProject?: Record<string, unknown>;
  customLuts?: unknown;
}

function readPersistedPhotoLutState(): {
  lutGrading: LutGradingState;
  lutGradingByProject: Record<string, LutGradingState>;
  customLuts: ParsedLut[];
} {
  const storage = resolveLutStorage();
  if (!storage) {
    return {
      lutGrading: createDefaultLutGradingState(),
      lutGradingByProject: {},
      customLuts: [],
    };
  }
  try {
    const raw = storage.getItem(PHOTO_LUT_STORAGE_KEY);
    if (!raw) {
      return {
        lutGrading: createDefaultLutGradingState(),
        lutGradingByProject: {},
        customLuts: [],
      };
    }
    const parsed = JSON.parse(raw) as PersistedPhotoLutPayload;
    const lutGrading = normalizeLutGradingState(parsed?.lutGrading);
    const lutGradingByProject: Record<string, LutGradingState> = {};
    if (parsed?.lutGradingByProject && typeof parsed.lutGradingByProject === "object") {
      for (const [projectId, entry] of Object.entries(parsed.lutGradingByProject)) {
        if (projectId) {
          lutGradingByProject[projectId] = normalizeLutGradingState(entry);
        }
      }
    }
    const customLuts = deserializeCustomLutsFromStorage(parsed?.customLuts);
    return { lutGrading, lutGradingByProject, customLuts };
  } catch {
    return {
      lutGrading: createDefaultLutGradingState(),
      lutGradingByProject: {},
      customLuts: [],
    };
  }
}

function writePersistedPhotoLutState(current: PhotoProState): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    const payload = {
      lutGrading: current.lutGrading,
      lutGradingByProject: current.lutGradingByProject,
      customLuts: serializeCustomLutsForStorage(current.customLuts),
    };
    storage.setItem(PHOTO_LUT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function clearPersistedPhotoLutState(): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    storage.removeItem(PHOTO_LUT_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

interface PersistedPhotoCropStraightenPayload {
  cropStraighten?: unknown;
  cropStraightenByProject?: Record<string, unknown>;
}

export function normalizeCropStraightenConfig(raw: unknown): CropStraightenConfig {
  const defaults = createDefaultCropStraightenConfig();
  if (!raw || typeof raw !== "object") {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const rawRect = (obj.rect && typeof obj.rect === "object" ? obj.rect : {}) as Record<
    string,
    unknown
  >;
  const x = Math.max(0, Math.min(1, asFiniteNumber(rawRect.x, defaults.rect.x)));
  const y = Math.max(0, Math.min(1, asFiniteNumber(rawRect.y, defaults.rect.y)));
  const maxW = Math.max(1e-6, 1 - x);
  const maxH = Math.max(1e-6, 1 - y);
  const width = Math.max(1e-6, Math.min(maxW, asFiniteNumber(rawRect.width, defaults.rect.width)));
  const height = Math.max(
    1e-6,
    Math.min(maxH, asFiniteNumber(rawRect.height, defaults.rect.height)),
  );
  const aspectPreset =
    typeof obj.aspectPreset === "string" &&
    VALID_CROP_ASPECT_PRESETS.has(obj.aspectPreset as CropAspectPresetId)
      ? (obj.aspectPreset as CropAspectPresetId)
      : defaults.aspectPreset;
  const guideOverlay =
    typeof obj.guideOverlay === "string" &&
    VALID_CROP_GUIDE_OVERLAYS.has(obj.guideOverlay as CropGuideOverlay)
      ? (obj.guideOverlay as CropGuideOverlay)
      : defaults.guideOverlay;
  const customRatio =
    typeof obj.customRatio === "number" && Number.isFinite(obj.customRatio) && obj.customRatio > 0
      ? obj.customRatio
      : undefined;

  return {
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : defaults.enabled,
    aspectPreset,
    ...(customRatio !== undefined ? { customRatio } : {}),
    rect: { x, y, width, height },
    straightenDeg: clampStraightenDeg(asFiniteNumber(obj.straightenDeg, defaults.straightenDeg)),
    rotate90Steps: normalizeRotate90Steps(
      asFiniteNumber(obj.rotate90Steps, defaults.rotate90Steps),
    ),
    flipHorizontal:
      typeof obj.flipHorizontal === "boolean" ? obj.flipHorizontal : defaults.flipHorizontal,
    flipVertical: typeof obj.flipVertical === "boolean" ? obj.flipVertical : defaults.flipVertical,
    autoConstrainedInscribed:
      typeof obj.autoConstrainedInscribed === "boolean"
        ? obj.autoConstrainedInscribed
        : defaults.autoConstrainedInscribed,
    guideOverlay,
  };
}

function readPersistedPhotoCropStraightenState(): {
  cropStraighten: CropStraightenConfig;
  cropStraightenByProject: Record<string, CropStraightenConfig>;
} {
  const storage = resolveLutStorage();
  if (!storage) {
    return {
      cropStraighten: createDefaultCropStraightenConfig(),
      cropStraightenByProject: {},
    };
  }
  try {
    const raw = storage.getItem(PHOTO_CROP_STRAIGHTEN_STORAGE_KEY);
    if (!raw) {
      return {
        cropStraighten: createDefaultCropStraightenConfig(),
        cropStraightenByProject: {},
      };
    }
    const parsed = JSON.parse(raw) as PersistedPhotoCropStraightenPayload;
    const cropStraighten = normalizeCropStraightenConfig(parsed?.cropStraighten);
    const cropStraightenByProject: Record<string, CropStraightenConfig> = {};
    if (parsed?.cropStraightenByProject && typeof parsed.cropStraightenByProject === "object") {
      for (const [projectId, entry] of Object.entries(parsed.cropStraightenByProject)) {
        if (projectId) {
          cropStraightenByProject[projectId] = normalizeCropStraightenConfig(entry);
        }
      }
    }
    return { cropStraighten, cropStraightenByProject };
  } catch {
    return {
      cropStraighten: createDefaultCropStraightenConfig(),
      cropStraightenByProject: {},
    };
  }
}

function writePersistedPhotoCropStraightenState(current: PhotoProState): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    const payload = {
      cropStraighten: current.cropStraighten,
      cropStraightenByProject: current.cropStraightenByProject,
    };
    storage.setItem(PHOTO_CROP_STRAIGHTEN_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function clearPersistedPhotoCropStraightenState(): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    storage.removeItem(PHOTO_CROP_STRAIGHTEN_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

interface PersistedPhotoLensPerspectivePayload {
  lensPerspective?: unknown;
  lensPerspectiveByProject?: Record<string, unknown>;
}

function readPersistedPhotoLensPerspectiveState(): {
  lensPerspective: LensPerspectiveConfig;
  lensPerspectiveByProject: Record<string, LensPerspectiveConfig>;
} {
  const storage = resolveLutStorage();
  if (!storage) {
    return {
      lensPerspective: createDefaultLensPerspectiveConfig(),
      lensPerspectiveByProject: {},
    };
  }
  try {
    const raw = storage.getItem(PHOTO_LENS_PERSPECTIVE_STORAGE_KEY);
    if (!raw) {
      return {
        lensPerspective: createDefaultLensPerspectiveConfig(),
        lensPerspectiveByProject: {},
      };
    }
    const parsed = JSON.parse(raw) as PersistedPhotoLensPerspectivePayload;
    const lensPerspective = normalizeLensPerspectiveConfig(parsed?.lensPerspective);
    const lensPerspectiveByProject: Record<string, LensPerspectiveConfig> = {};
    if (parsed?.lensPerspectiveByProject && typeof parsed.lensPerspectiveByProject === "object") {
      for (const [projectId, entry] of Object.entries(parsed.lensPerspectiveByProject)) {
        if (projectId) {
          lensPerspectiveByProject[projectId] = normalizeLensPerspectiveConfig(entry);
        }
      }
    }
    return { lensPerspective, lensPerspectiveByProject };
  } catch {
    return {
      lensPerspective: createDefaultLensPerspectiveConfig(),
      lensPerspectiveByProject: {},
    };
  }
}

function writePersistedPhotoLensPerspectiveState(current: PhotoProState): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    const payload = {
      lensPerspective: current.lensPerspective,
      lensPerspectiveByProject: current.lensPerspectiveByProject,
    };
    storage.setItem(PHOTO_LENS_PERSPECTIVE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function clearPersistedPhotoLensPerspectiveState(): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    storage.removeItem(PHOTO_LENS_PERSPECTIVE_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

interface PersistedPhotoMagicWandPayload {
  magicWand?: unknown;
  magicWandByProject?: Record<string, unknown>;
}

export function normalizeMagicWandConfig(raw: unknown): MagicWandConfig {
  const defaults = createDefaultMagicWandConfig();
  if (!raw || typeof raw !== "object") {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  return sanitizeMagicWandConfig({
    enabled: typeof obj.enabled === "boolean" ? obj.enabled : defaults.enabled,
    seedX: asFiniteNumber(obj.seedX, defaults.seedX),
    seedY: asFiniteNumber(obj.seedY, defaults.seedY),
    targetColorHex: asNonEmptyString(obj.targetColorHex, defaults.targetColorHex),
    sampleMode: obj.sampleMode === "color_range" ? "color_range" : "seed_pixel",
    tolerance: asFiniteNumber(obj.tolerance, defaults.tolerance),
    contiguous: typeof obj.contiguous === "boolean" ? obj.contiguous : defaults.contiguous,
    featherPx: asFiniteNumber(obj.featherPx, defaults.featherPx),
    expandContractPx: asFiniteNumber(obj.expandContractPx, defaults.expandContractPx),
    edgeContrastPct: asFiniteNumber(obj.edgeContrastPct, defaults.edgeContrastPct),
    invertMask: typeof obj.invertMask === "boolean" ? obj.invertMask : defaults.invertMask,
    actionMode:
      obj.actionMode === "keep_selected_subject" ? "keep_selected_subject" : "remove_selected_bg",
  });
}

export function isDefaultMagicWandConfig(config: MagicWandConfig): boolean {
  const safe = sanitizeMagicWandConfig(config);
  const defaults = createDefaultMagicWandConfig();
  return (
    safe.enabled === defaults.enabled &&
    safe.seedX === defaults.seedX &&
    safe.seedY === defaults.seedY &&
    safe.targetColorHex === defaults.targetColorHex &&
    safe.sampleMode === defaults.sampleMode &&
    safe.tolerance === defaults.tolerance &&
    safe.contiguous === defaults.contiguous &&
    safe.featherPx === defaults.featherPx &&
    safe.expandContractPx === defaults.expandContractPx &&
    safe.edgeContrastPct === defaults.edgeContrastPct &&
    safe.invertMask === defaults.invertMask &&
    safe.actionMode === defaults.actionMode
  );
}

function readPersistedPhotoMagicWandState(): {
  magicWand: MagicWandConfig;
  magicWandByProject: Record<string, MagicWandConfig>;
} {
  const storage = resolveLutStorage();
  if (!storage) {
    return {
      magicWand: createDefaultMagicWandConfig(),
      magicWandByProject: {},
    };
  }
  try {
    const raw = storage.getItem(PHOTO_MAGIC_WAND_STORAGE_KEY);
    if (!raw) {
      return {
        magicWand: createDefaultMagicWandConfig(),
        magicWandByProject: {},
      };
    }
    const parsed = JSON.parse(raw) as PersistedPhotoMagicWandPayload;
    const magicWand = normalizeMagicWandConfig(parsed?.magicWand);
    const magicWandByProject: Record<string, MagicWandConfig> = {};
    if (parsed?.magicWandByProject && typeof parsed.magicWandByProject === "object") {
      for (const [projectId, entry] of Object.entries(parsed.magicWandByProject)) {
        if (projectId) {
          magicWandByProject[projectId] = normalizeMagicWandConfig(entry);
        }
      }
    }
    return { magicWand, magicWandByProject };
  } catch {
    return {
      magicWand: createDefaultMagicWandConfig(),
      magicWandByProject: {},
    };
  }
}

function writePersistedPhotoMagicWandState(current: PhotoProState): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    const payload = {
      magicWand: current.magicWand,
      magicWandByProject: current.magicWandByProject,
    };
    storage.setItem(PHOTO_MAGIC_WAND_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function clearPersistedPhotoMagicWandState(): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    storage.removeItem(PHOTO_MAGIC_WAND_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

interface PersistedPhotoColorMatchWipePayload {
  colorMatchWipe?: unknown;
  colorMatchWipeByProject?: Record<string, unknown>;
}

function readPersistedPhotoColorMatchWipeState(): {
  colorMatchWipe: ColorMatchWipeState;
  colorMatchWipeByProject: Record<string, ColorMatchWipeState>;
} {
  const storage = resolveLutStorage();
  if (!storage) {
    return {
      colorMatchWipe: createDefaultColorMatchWipeState(),
      colorMatchWipeByProject: {},
    };
  }
  try {
    const raw = storage.getItem(PHOTO_COLOR_MATCH_WIPE_STORAGE_KEY);
    if (!raw) {
      return {
        colorMatchWipe: createDefaultColorMatchWipeState(),
        colorMatchWipeByProject: {},
      };
    }
    const parsed = JSON.parse(raw) as PersistedPhotoColorMatchWipePayload;
    const colorMatchWipe = normalizeColorMatchWipeState(parsed?.colorMatchWipe);
    const colorMatchWipeByProject: Record<string, ColorMatchWipeState> = {};
    if (parsed?.colorMatchWipeByProject && typeof parsed.colorMatchWipeByProject === "object") {
      for (const [projectId, entry] of Object.entries(parsed.colorMatchWipeByProject)) {
        if (projectId) {
          colorMatchWipeByProject[projectId] = normalizeColorMatchWipeState(entry);
        }
      }
    }
    return { colorMatchWipe, colorMatchWipeByProject };
  } catch {
    return {
      colorMatchWipe: createDefaultColorMatchWipeState(),
      colorMatchWipeByProject: {},
    };
  }
}

function writePersistedPhotoColorMatchWipeState(current: PhotoProState): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    const colorMatchWipeByProject: Record<string, PersistedColorMatchWipePayloadEntry> = {};
    for (const [projectId, entry] of Object.entries(current.colorMatchWipeByProject)) {
      colorMatchWipeByProject[projectId] = serializeColorMatchWipeStateForStorage(entry);
    }
    const payload = {
      colorMatchWipe: serializeColorMatchWipeStateForStorage(current.colorMatchWipe),
      colorMatchWipeByProject,
    };
    storage.setItem(PHOTO_COLOR_MATCH_WIPE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function clearPersistedPhotoColorMatchWipeState(): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    storage.removeItem(PHOTO_COLOR_MATCH_WIPE_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

interface PersistedPhotoLevelsHslPayload {
  levels?: unknown;
  hslMixer?: unknown;
  levelsByProject?: Record<string, unknown>;
  hslMixerByProject?: Record<string, unknown>;
}

export function normalizeLevelsState(raw: unknown): LevelsState {
  const defaults = createDefaultLevelsState();
  if (!raw || typeof raw !== "object") {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  return {
    rgb: normalizeLevelsChannel(
      obj.rgb && typeof obj.rgb === "object" ? (obj.rgb as Partial<LevelsState["rgb"]>) : undefined,
    ),
    r: normalizeLevelsChannel(
      obj.r && typeof obj.r === "object" ? (obj.r as Partial<LevelsState["r"]>) : undefined,
    ),
    g: normalizeLevelsChannel(
      obj.g && typeof obj.g === "object" ? (obj.g as Partial<LevelsState["g"]>) : undefined,
    ),
    b: normalizeLevelsChannel(
      obj.b && typeof obj.b === "object" ? (obj.b as Partial<LevelsState["b"]>) : undefined,
    ),
  };
}

export function normalizeHslMixerState(raw: unknown): HslMixerState {
  const defaults = createDefaultHslMixerState();
  if (!raw || typeof raw !== "object") {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const normalized: HslMixerState = { ...defaults };
  for (const band of HSL_COLOR_BANDS) {
    const entry = obj[band.id];
    normalized[band.id] = normalizeHslAdjustment(
      entry && typeof entry === "object"
        ? (entry as Partial<HslMixerState[typeof band.id]>)
        : undefined,
    );
  }
  return normalized;
}

function readPersistedPhotoLevelsHslState(): {
  levels: LevelsState;
  hslMixer: HslMixerState;
  levelsByProject: Record<string, LevelsState>;
  hslMixerByProject: Record<string, HslMixerState>;
} {
  const fallback = {
    levels: createDefaultLevelsState(),
    hslMixer: createDefaultHslMixerState(),
    levelsByProject: {},
    hslMixerByProject: {},
  };
  const storage = resolveLutStorage();
  if (!storage) {
    return fallback;
  }
  try {
    const raw = storage.getItem(PHOTO_LEVELS_HSL_STORAGE_KEY);
    if (!raw) {
      return fallback;
    }
    const parsed = JSON.parse(raw) as PersistedPhotoLevelsHslPayload;
    const levels = normalizeLevelsState(parsed?.levels);
    const hslMixer = normalizeHslMixerState(parsed?.hslMixer);
    const levelsByProject: Record<string, LevelsState> = {};
    if (parsed?.levelsByProject && typeof parsed.levelsByProject === "object") {
      for (const [projectId, entry] of Object.entries(parsed.levelsByProject)) {
        if (projectId) {
          levelsByProject[projectId] = normalizeLevelsState(entry);
        }
      }
    }
    const hslMixerByProject: Record<string, HslMixerState> = {};
    if (parsed?.hslMixerByProject && typeof parsed.hslMixerByProject === "object") {
      for (const [projectId, entry] of Object.entries(parsed.hslMixerByProject)) {
        if (projectId) {
          hslMixerByProject[projectId] = normalizeHslMixerState(entry);
        }
      }
    }
    return { levels, hslMixer, levelsByProject, hslMixerByProject };
  } catch {
    return fallback;
  }
}

function writePersistedPhotoLevelsHslState(current: PhotoProState): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    const payload = {
      levels: current.levels,
      hslMixer: current.hslMixer,
      levelsByProject: current.levelsByProject,
      hslMixerByProject: current.hslMixerByProject,
    };
    storage.setItem(PHOTO_LEVELS_HSL_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function clearPersistedPhotoLevelsHslState(): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    storage.removeItem(PHOTO_LEVELS_HSL_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

interface PersistedPhotoSmartFiltersPayload {
  smartFilters?: unknown;
  smartFiltersByProject?: Record<string, unknown>;
}

function readPersistedPhotoSmartFiltersState(): {
  smartFilters: SmartFilterStack;
  smartFiltersByProject: Record<string, SmartFilterStack>;
} {
  const storage = resolveLutStorage();
  if (!storage) {
    return {
      smartFilters: createEmptySmartFilterStack(),
      smartFiltersByProject: {},
    };
  }
  try {
    const raw = storage.getItem(PHOTO_SMART_FILTERS_STORAGE_KEY);
    if (!raw) {
      return {
        smartFilters: createEmptySmartFilterStack(),
        smartFiltersByProject: {},
      };
    }
    const parsed = JSON.parse(raw) as PersistedPhotoSmartFiltersPayload;
    const smartFilters = normalizeSmartFilterStack(parsed?.smartFilters);
    const smartFiltersByProject: Record<string, SmartFilterStack> = {};
    if (parsed?.smartFiltersByProject && typeof parsed.smartFiltersByProject === "object") {
      for (const [projectId, stackRaw] of Object.entries(parsed.smartFiltersByProject)) {
        if (projectId) {
          smartFiltersByProject[projectId] = normalizeSmartFilterStack(stackRaw);
        }
      }
    }
    return { smartFilters, smartFiltersByProject };
  } catch {
    return {
      smartFilters: createEmptySmartFilterStack(),
      smartFiltersByProject: {},
    };
  }
}

function writePersistedPhotoSmartFiltersState(current: PhotoProState): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    const payload = {
      smartFilters: current.smartFilters,
      smartFiltersByProject: current.smartFiltersByProject,
    };
    storage.setItem(PHOTO_SMART_FILTERS_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function clearPersistedPhotoSmartFiltersState(): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    storage.removeItem(PHOTO_SMART_FILTERS_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

function createInitialState(hydrateStorage = true): PhotoProState {
  const persistedLevelsHsl = hydrateStorage
    ? readPersistedPhotoLevelsHslState()
    : {
        levels: createDefaultLevelsState(),
        hslMixer: createDefaultHslMixerState(),
        levelsByProject: {},
        hslMixerByProject: {},
      };
  const persistedSmartFilters = hydrateStorage
    ? readPersistedPhotoSmartFiltersState()
    : {
        smartFilters: createEmptySmartFilterStack(),
        smartFiltersByProject: {},
      };
  const persistedLut = hydrateStorage
    ? readPersistedPhotoLutState()
    : {
        lutGrading: createDefaultLutGradingState(),
        lutGradingByProject: {},
        customLuts: [],
      };
  const persistedLayerStyles = hydrateStorage
    ? readPersistedPhotoLayerStylesState()
    : {
        layerStyles: {},
        copiedLayerStyle: null,
      };
  const persistedLiquify = hydrateStorage
    ? readPersistedPhotoLiquifyState()
    : {
        layerLiquify: {},
        layerLiquifyByProject: {},
      };
  const persistedPerspectiveWarp = hydrateStorage
    ? readPersistedPhotoPerspectiveWarpState()
    : {
        layerPerspectiveWarp: {},
        layerPerspectiveWarpByProject: {},
      };
  const persistedPenCutout = hydrateStorage
    ? readPersistedPhotoPenCutoutState()
    : {
        layerPenCutout: {},
        layerPenCutoutByProject: {},
      };
  const persistedBlendIf = hydrateStorage
    ? readPersistedPhotoBlendIfState()
    : {
        layerBlendIf: {},
        layerBlendIfByProject: {},
      };
  const persistedGroundReflection = hydrateStorage
    ? readPersistedPhotoGroundReflectionState()
    : {
        layerGroundReflection: {},
        layerGroundReflectionByProject: {},
      };
  const persistedCropStraighten = hydrateStorage
    ? readPersistedPhotoCropStraightenState()
    : {
        cropStraighten: createDefaultCropStraightenConfig(),
        cropStraightenByProject: {},
      };
  const persistedLensPerspective = hydrateStorage
    ? readPersistedPhotoLensPerspectiveState()
    : {
        lensPerspective: createDefaultLensPerspectiveConfig(),
        lensPerspectiveByProject: {},
      };
  const persistedMagicWand = hydrateStorage
    ? readPersistedPhotoMagicWandState()
    : {
        magicWand: createDefaultMagicWandConfig(),
        magicWandByProject: {},
      };
  const persistedColorMatchWipe = hydrateStorage
    ? readPersistedPhotoColorMatchWipeState()
    : {
        colorMatchWipe: createDefaultColorMatchWipeState(),
        colorMatchWipeByProject: {},
      };
  return {
    extendedTool: null,
    marqueeShape: "rect",
    marqueeFeatherPx: 0,
    selection: null,
    draftPenPath: null,
    committedPenPath: null,
    draftLasso: null,
    committedLasso: null,
    pathFeatherPx: 0,
    pathFillRule: "nonzero",
    pathSelectionMask: null,
    sampledColor: null,
    foregroundHex: "#e6e8ec",
    backgroundHex: "#141518",
    brushRadiusPx: 24,
    brushOpacity: 0.85,
    brushHardness: 0.65,
    maskMode: "mask_hide",
    layerMaskOptions: {},
    layerSelectionMasks: {},
    strokes: [],
    healingPatches: [],
    cloneStrokes: [],
    cloneSource: null,
    guides: [],
    textDraft: { ...DEFAULT_TEXT_SPEC },
    shapeDraft: { ...DEFAULT_SHAPE_SPEC },
    toneCurve: createDefaultToneCurve(),
    levels: persistedLevelsHsl.levels,
    hslMixer: persistedLevelsHsl.hslMixer,
    levelsByProject: persistedLevelsHsl.levelsByProject,
    hslMixerByProject: persistedLevelsHsl.hslMixerByProject,
    smartFilters: persistedSmartFilters.smartFilters,
    smartFiltersByProject: persistedSmartFilters.smartFiltersByProject,
    lutGrading: persistedLut.lutGrading,
    lutGradingByProject: persistedLut.lutGradingByProject,
    customLuts: persistedLut.customLuts,
    lutImportError: null,
    cropStraighten: persistedCropStraighten.cropStraighten,
    cropStraightenByProject: persistedCropStraighten.cropStraightenByProject,
    lensPerspective: persistedLensPerspective.lensPerspective,
    lensPerspectiveByProject: persistedLensPerspective.lensPerspectiveByProject,
    magicWand: persistedMagicWand.magicWand,
    magicWandByProject: persistedMagicWand.magicWandByProject,
    magicWandSeedPickActive: false,
    magicWandPreviewSample: null,
    colorMatchWipe: persistedColorMatchWipe.colorMatchWipe,
    colorMatchWipeByProject: persistedColorMatchWipe.colorMatchWipeByProject,
    canvasExtensionFillByProject: {},
    layerTransforms: {},
    layerEffects: {},
    layerStyles: persistedLayerStyles.layerStyles,
    copiedLayerStyle: persistedLayerStyles.copiedLayerStyle,
    layerLiquify: persistedLiquify.layerLiquify,
    layerLiquifyByProject: persistedLiquify.layerLiquifyByProject,
    layerPerspectiveWarp: persistedPerspectiveWarp.layerPerspectiveWarp,
    layerPerspectiveWarpByProject: persistedPerspectiveWarp.layerPerspectiveWarpByProject,
    perspectiveWarpEditActive: false,
    layerPenCutout: persistedPenCutout.layerPenCutout,
    layerPenCutoutByProject: persistedPenCutout.layerPenCutoutByProject,
    penCutoutEditActive: false,
    layerGroundReflection: persistedGroundReflection.layerGroundReflection,
    layerGroundReflectionByProject: persistedGroundReflection.layerGroundReflectionByProject,
    layerBlendIf: persistedBlendIf.layerBlendIf,
    layerBlendIfByProject: persistedBlendIf.layerBlendIfByProject,
    layerTextSpecs: {},
    layerShapeSpecs: {},
    removedLayerIds: {},
    tauriSnapshotOverride: null,
    pendingAttachment: null,
    previewDiagnostic: null,
    histogramDiagnostic: null,
    eyedropperDiagnostic: null,
    exportDiagnostic: null,
    previewReloadNonce: 0,
  };
}

export interface PhotoRetouchSyncContext {
  enabled: boolean;
  projectId: string | null;
  selectedLayerId: string | null;
  canvasWidth: number;
  canvasHeight: number;
}

export interface PhotoRetouchIpcBridge {
  setToneCurve?: (
    projectId: string,
    toneCurve: ToneCurveState,
  ) => Promise<ProjectSnapshotDto_Serialize | null>;
  setSelection?: (
    projectId: string,
    selection: SelectionRegion | null,
    canvas?: { width: number; height: number },
  ) => Promise<ProjectSnapshotDto_Serialize | null>;
  appendLayerBrushStroke?: (
    projectId: string,
    layerId: string,
    stroke: BrushStrokeRecord,
  ) => Promise<ProjectSnapshotDto_Serialize | null>;
  clearLayerBrushStrokes?: (
    projectId: string,
    layerId: string,
  ) => Promise<ProjectSnapshotDto_Serialize | null>;
  samplePhotoPixel?: (projectId: string, x: number, y: number) => Promise<SampledPixelColor | null>;
}

const DEFAULT_RETOUCH_SYNC_CONTEXT: PhotoRetouchSyncContext = {
  enabled: false,
  projectId: null,
  selectedLayerId: null,
  canvasWidth: 1920,
  canvasHeight: 1080,
};

let state: PhotoProState = createInitialState();
let retouchSyncContext: PhotoRetouchSyncContext = { ...DEFAULT_RETOUCH_SYNC_CONTEXT };
let retouchIpcBridge: PhotoRetouchIpcBridge | null = null;
const listeners = new Set<() => void>();

function syncToneCurveToBackend(toneCurve: ToneCurveState): void {
  if (!retouchSyncContext.enabled || !retouchSyncContext.projectId) return;
  if (!retouchIpcBridge?.setToneCurve) return;
  void retouchIpcBridge.setToneCurve(retouchSyncContext.projectId, toneCurve).catch(() => {});
}

function syncSelectionToBackend(selection: SelectionRegion | null): void {
  if (!retouchSyncContext.enabled || !retouchSyncContext.projectId) return;
  if (!retouchIpcBridge?.setSelection) return;
  void retouchIpcBridge
    .setSelection(retouchSyncContext.projectId, selection, {
      width: retouchSyncContext.canvasWidth,
      height: retouchSyncContext.canvasHeight,
    })
    .catch(() => {});
}

function syncAppendBrushStrokeToBackend(stroke: BrushStrokeRecord): void {
  if (
    !retouchSyncContext.enabled ||
    !retouchSyncContext.projectId ||
    !retouchSyncContext.selectedLayerId
  ) {
    return;
  }
  if (!retouchIpcBridge?.appendLayerBrushStroke) return;
  void retouchIpcBridge
    .appendLayerBrushStroke(
      retouchSyncContext.projectId,
      retouchSyncContext.selectedLayerId,
      stroke,
    )
    .catch(() => {});
}

function syncClearBrushStrokesToBackend(): void {
  if (
    !retouchSyncContext.enabled ||
    !retouchSyncContext.projectId ||
    !retouchSyncContext.selectedLayerId
  ) {
    return;
  }
  if (!retouchIpcBridge?.clearLayerBrushStrokes) return;
  void retouchIpcBridge
    .clearLayerBrushStrokes(retouchSyncContext.projectId, retouchSyncContext.selectedLayerId)
    .catch(() => {});
}

function syncSamplePhotoPixelFromBackend(sampled: SampledPixelColor): void {
  if (!retouchSyncContext.enabled || !retouchSyncContext.projectId) return;
  if (!retouchIpcBridge?.samplePhotoPixel) return;
  void retouchIpcBridge
    .samplePhotoPixel(retouchSyncContext.projectId, sampled.x, sampled.y)
    .then((exact) => {
      if (exact) {
        setState((prev) => ({ ...prev, sampledColor: exact }));
      }
    })
    .catch(() => {});
}

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setState(updater: (prev: PhotoProState) => PhotoProState): void {
  const next = updater(state);
  if (next === state) return;
  state = next;
  emit();
}

export function getPhotoProState(): PhotoProState {
  return state;
}

export function subscribePhotoProState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePhotoProState(): PhotoProState {
  return useSyncExternalStore(subscribePhotoProState, getPhotoProState, getPhotoProState);
}

export function usePhotoProSelector<T>(selector: (proState: PhotoProState) => T): T {
  const getSnapshot = useCallback(() => selector(getPhotoProState()), [selector]);
  return useSyncExternalStore(subscribePhotoProState, getSnapshot, getSnapshot);
}

export function useSyncPendingLayerAttachment(project: ProjectSnapshotDto_Serialize | null): void {
  const proState = usePhotoProState();

  useEffect(() => {
    const pending = proState.pendingAttachment;
    if (!pending || !project) return;
    const baseline = new Set(pending.baselineLayerIds);
    const newlyAdded = project.layers.find((layer) => !baseline.has(layer.id));
    if (newlyAdded) {
      photoProActions.attachLayerMeta(newlyAdded.id, pending);
    }
  }, [project, proState.pendingAttachment]);
}

export function isExtendedOnlyTool(
  tool: ExtendedPhotoToolId,
): tool is Exclude<ExtendedPhotoToolId, PhotoToolId> {
  return (
    tool === "brush" ||
    tool === "mask" ||
    tool === "marquee" ||
    tool === "pen" ||
    tool === "lasso" ||
    tool === "polygonal_lasso" ||
    tool === "magic_wand" ||
    tool === "shape" ||
    tool === "healing" ||
    tool === "clone"
  );
}

export function computePointsBoundingBox(
  points: readonly Point2D[],
  canvasWidth: number,
  canvasHeight: number,
): { x: number; y: number; width: number; height: number } | null {
  if (points.length === 0) return null;
  const safeW = Math.max(1, Math.floor(canvasWidth));
  const safeH = Math.max(1, Math.floor(canvasHeight));
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  const x = Math.max(0, Math.min(safeW - 1, Math.floor(minX)));
  const y = Math.max(0, Math.min(safeH - 1, Math.floor(minY)));
  const right = Math.max(x + 1, Math.min(safeW, Math.ceil(maxX)));
  const bottom = Math.max(y + 1, Math.min(safeH, Math.ceil(maxY)));
  return {
    x,
    y,
    width: Math.max(1, right - x),
    height: Math.max(1, bottom - y),
  };
}

function isPenPathClosable(path: VectorPenPath | null): boolean {
  if (!path) return false;
  if (path.anchors.length >= 3) return true;
  if (path.anchors.length === 2) {
    return path.anchors.some((anchor) => anchor.inHandle !== null || anchor.outHandle !== null);
  }
  return false;
}

function buildPathSelectionMaskFromState(
  current: PhotoProState,
  canvasWidth: number,
  canvasHeight: number,
  featherPx: number,
  fillRule: PathFillRule,
): PathSelectionMaskState | null {
  const safeW = Math.max(1, Math.floor(canvasWidth));
  const safeH = Math.max(1, Math.floor(canvasHeight));
  const clampedFeather = clampFeatherPx(featherPx);

  if (current.committedPenPath?.closed) {
    const penPath: VectorPenPath = {
      ...current.committedPenPath,
      fillRule,
    };
    const sampledPoints = flattenVectorPenPath(penPath, 0.5);
    const bounds = computePointsBoundingBox(sampledPoints, safeW, safeH);
    if (!bounds || sampledPoints.length < 3) return null;
    const alphaMask = rasterizePathSelectionMask(penPath, safeW, safeH, {
      featherPx: clampedFeather,
      fillRule,
    });
    return {
      source: "pen",
      width: safeW,
      height: safeH,
      featherPx: clampedFeather,
      fillRule,
      alphaMask,
      svgPathD: vectorPenPathToSvgD(penPath),
      bounds,
    };
  }

  if (current.committedLasso?.closed) {
    const lasso: LassoSelectionPath = {
      ...current.committedLasso,
      featherPx: clampedFeather,
      fillRule,
    };
    const bounds = computePointsBoundingBox(lasso.points, safeW, safeH);
    if (!bounds || lasso.points.length < 3) return null;
    const alphaMask = rasterizePathSelectionMask(lasso, safeW, safeH, {
      featherPx: clampedFeather,
      fillRule,
    });
    return {
      source: lasso.mode === "freehand" ? "lasso" : "polygonal_lasso",
      width: safeW,
      height: safeH,
      featherPx: clampedFeather,
      fillRule,
      alphaMask,
      svgPathD: polygonToSvgD(lasso.points, true),
      bounds,
    };
  }

  return null;
}

let penPathCounter = 0;

function nextPenPathId(): string {
  penPathCounter += 1;
  return `pen_path_${penPathCounter}`;
}

export function resolveProjectLevels(
  proState: PhotoProState,
  projectId?: string | null,
): LevelsState {
  if (projectId && proState.levelsByProject[projectId]) {
    return proState.levelsByProject[projectId];
  }
  return proState.levels;
}

export function resolveProjectHslMixer(
  proState: PhotoProState,
  projectId?: string | null,
): HslMixerState {
  if (projectId && proState.hslMixerByProject[projectId]) {
    return proState.hslMixerByProject[projectId];
  }
  return proState.hslMixer;
}

export function resolveProjectSmartFilters(
  proState: PhotoProState,
  projectId?: string | null,
): SmartFilterStack {
  if (projectId && proState.smartFiltersByProject[projectId]) {
    return proState.smartFiltersByProject[projectId];
  }
  return proState.smartFilters;
}

export function resolveProjectLutGrading(
  proState: PhotoProState,
  projectId?: string | null,
): LutGradingState {
  if (projectId && proState.lutGradingByProject[projectId]) {
    return proState.lutGradingByProject[projectId];
  }
  return proState.lutGrading;
}

export function resolveProjectCropStraighten(
  proState: PhotoProState,
  projectId?: string | null,
): CropStraightenConfig {
  if (projectId && proState.cropStraightenByProject[projectId]) {
    return proState.cropStraightenByProject[projectId];
  }
  return proState.cropStraighten;
}

export function hasActiveCropStraightenForProject(
  proState: PhotoProState,
  projectId?: string | null,
): boolean {
  return hasActiveCropStraighten(resolveProjectCropStraighten(proState, projectId));
}

export function resolveProjectLensPerspective(
  proState: PhotoProState,
  projectId?: string | null,
): LensPerspectiveConfig {
  if (projectId && proState.lensPerspectiveByProject[projectId]) {
    return proState.lensPerspectiveByProject[projectId];
  }
  return proState.lensPerspective;
}

export function hasActiveLensPerspectiveForProject(
  proState: PhotoProState,
  projectId?: string | null,
): boolean {
  return hasActiveLensPerspective(resolveProjectLensPerspective(proState, projectId));
}

export function resolveProjectMagicWand(
  proState: PhotoProState,
  projectId?: string | null,
): MagicWandConfig {
  if (projectId && proState.magicWandByProject[projectId]) {
    return proState.magicWandByProject[projectId];
  }
  return proState.magicWand;
}

export function hasActiveMagicWandForProject(
  proState: PhotoProState,
  projectId?: string | null,
): boolean {
  return resolveProjectMagicWand(proState, projectId).enabled;
}

export function resolveProjectCanvasExtensionFill(
  proState: PhotoProState,
  projectId?: string | null,
): CanvasExtensionFillConfig | null {
  if (!projectId) return null;
  return proState.canvasExtensionFillByProject[projectId] ?? null;
}

export function areMagicWandPreviewSamplesEqual(
  a: MagicWandPreviewSample | null,
  b: MagicWandPreviewSample | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.projectId !== b.projectId ||
    a.layerId !== b.layerId ||
    a.width !== b.width ||
    a.height !== b.height ||
    a.rgba.length !== b.rgba.length
  ) {
    return false;
  }
  for (let i = 0; i < a.rgba.length; i += 1) {
    if (a.rgba[i] !== b.rgba[i]) return false;
  }
  return true;
}

export function resolveProjectMagicWandPreviewSample(
  proState: PhotoProState,
  projectId?: string | null,
): MagicWandPreviewSample | null {
  const sample = proState.magicWandPreviewSample;
  if (!sample) return null;
  if (projectId && sample.projectId !== projectId) return null;
  return sample;
}

export function resolveProjectColorMatchWipe(
  proState: PhotoProState,
  projectId?: string | null,
): ColorMatchWipeState {
  if (projectId && proState.colorMatchWipeByProject[projectId]) {
    return proState.colorMatchWipeByProject[projectId];
  }
  return proState.colorMatchWipe;
}

export function hasActiveColorMatchWipeForProject(
  proState: PhotoProState,
  projectId?: string | null,
): boolean {
  return hasActiveColorMatchWipe(resolveProjectColorMatchWipe(proState, projectId));
}

function updateProjectColorMatchWipe(
  projectId: string | null | undefined,
  updater: (current: ColorMatchWipeState) => ColorMatchWipeState,
): ColorMatchWipeState {
  let nextState: ColorMatchWipeState = createDefaultColorMatchWipeState();
  setState((prev) => {
    if (projectId) {
      const current = prev.colorMatchWipeByProject[projectId] ?? createDefaultColorMatchWipeState();
      nextState = normalizeColorMatchWipeState(updater(current));
      return {
        ...prev,
        colorMatchWipeByProject: { ...prev.colorMatchWipeByProject, [projectId]: nextState },
      };
    }
    const syncedProjectId = retouchSyncContext.projectId;
    const current =
      syncedProjectId && prev.colorMatchWipeByProject[syncedProjectId]
        ? prev.colorMatchWipeByProject[syncedProjectId]
        : prev.colorMatchWipe;
    nextState = normalizeColorMatchWipeState(updater(current));
    return {
      ...prev,
      colorMatchWipe: nextState,
      ...(syncedProjectId
        ? {
            colorMatchWipeByProject: {
              ...prev.colorMatchWipeByProject,
              [syncedProjectId]: nextState,
            },
          }
        : {}),
    };
  });
  writePersistedPhotoColorMatchWipeState(state);
  return cloneColorMatchWipeState(nextState);
}

function updateProjectCropStraighten(
  projectId: string | null | undefined,
  updater: (current: CropStraightenConfig) => CropStraightenConfig,
): CropStraightenConfig {
  let nextConfig: CropStraightenConfig = createDefaultCropStraightenConfig();
  setState((prev) => {
    if (projectId) {
      const current =
        prev.cropStraightenByProject[projectId] ?? createDefaultCropStraightenConfig();
      nextConfig = normalizeCropStraightenConfig(updater(current));
      return {
        ...prev,
        cropStraightenByProject: { ...prev.cropStraightenByProject, [projectId]: nextConfig },
      };
    }
    const syncedProjectId = retouchSyncContext.projectId;
    const current =
      syncedProjectId && prev.cropStraightenByProject[syncedProjectId]
        ? prev.cropStraightenByProject[syncedProjectId]
        : prev.cropStraighten;
    nextConfig = normalizeCropStraightenConfig(updater(current));
    return {
      ...prev,
      cropStraighten: nextConfig,
      ...(syncedProjectId
        ? {
            cropStraightenByProject: {
              ...prev.cropStraightenByProject,
              [syncedProjectId]: nextConfig,
            },
          }
        : {}),
    };
  });
  writePersistedPhotoCropStraightenState(state);
  return cloneCropStraightenConfig(nextConfig);
}

function updateProjectLensPerspective(
  projectId: string | null | undefined,
  updater: (current: LensPerspectiveConfig) => LensPerspectiveConfig,
): LensPerspectiveConfig {
  let nextConfig: LensPerspectiveConfig = createDefaultLensPerspectiveConfig();
  setState((prev) => {
    if (projectId) {
      const current =
        prev.lensPerspectiveByProject[projectId] ?? createDefaultLensPerspectiveConfig();
      nextConfig = normalizeLensPerspectiveConfig(updater(current));
      return {
        ...prev,
        lensPerspectiveByProject: { ...prev.lensPerspectiveByProject, [projectId]: nextConfig },
      };
    }
    const syncedProjectId = retouchSyncContext.projectId;
    const current =
      syncedProjectId && prev.lensPerspectiveByProject[syncedProjectId]
        ? prev.lensPerspectiveByProject[syncedProjectId]
        : prev.lensPerspective;
    nextConfig = normalizeLensPerspectiveConfig(updater(current));
    return {
      ...prev,
      lensPerspective: nextConfig,
      ...(syncedProjectId
        ? {
            lensPerspectiveByProject: {
              ...prev.lensPerspectiveByProject,
              [syncedProjectId]: nextConfig,
            },
          }
        : {}),
    };
  });
  writePersistedPhotoLensPerspectiveState(state);
  return cloneLensPerspectiveConfig(nextConfig);
}

function updateProjectMagicWand(
  projectId: string | null | undefined,
  updater: (current: MagicWandConfig) => MagicWandConfig,
  options?: { magicWandSeedPickActive?: boolean },
): MagicWandConfig {
  let nextConfig: MagicWandConfig = createDefaultMagicWandConfig();
  setState((prev) => {
    const seedPickPatch =
      options?.magicWandSeedPickActive !== undefined
        ? { magicWandSeedPickActive: options.magicWandSeedPickActive }
        : {};
    if (projectId) {
      const current = prev.magicWandByProject[projectId] ?? createDefaultMagicWandConfig();
      nextConfig = sanitizeMagicWandConfig(updater(current));
      return {
        ...prev,
        ...seedPickPatch,
        magicWandByProject: { ...prev.magicWandByProject, [projectId]: nextConfig },
      };
    }
    const syncedProjectId = retouchSyncContext.projectId;
    const current =
      syncedProjectId && prev.magicWandByProject[syncedProjectId]
        ? prev.magicWandByProject[syncedProjectId]
        : prev.magicWand;
    nextConfig = sanitizeMagicWandConfig(updater(current));
    return {
      ...prev,
      ...seedPickPatch,
      magicWand: nextConfig,
      ...(syncedProjectId
        ? {
            magicWandByProject: {
              ...prev.magicWandByProject,
              [syncedProjectId]: nextConfig,
            },
          }
        : {}),
    };
  });
  writePersistedPhotoMagicWandState(state);
  return cloneMagicWandConfig(nextConfig);
}

export function resolveProjectActiveLut(
  proState: PhotoProState,
  projectId?: string | null,
): { readonly lut: ParsedLut; readonly intensity: number } | null {
  const grading = resolveProjectLutGrading(proState, projectId);
  if (grading.bypassed || !grading.selectedLutId) return null;
  const intensity = clampLutIntensity(grading.intensity);
  if (intensity <= 0) return null;
  const lut = resolveActiveLut(grading.selectedLutId, proState.customLuts);
  if (!lut) return null;
  return { lut, intensity };
}

function updateProjectLutGrading(
  projectId: string | null | undefined,
  updater: (current: LutGradingState) => LutGradingState,
): LutGradingState {
  let nextGrading: LutGradingState = createDefaultLutGradingState();
  setState((prev) => {
    if (projectId) {
      const current = prev.lutGradingByProject[projectId] ?? createDefaultLutGradingState();
      nextGrading = normalizeLutGradingState(updater(current));
      return {
        ...prev,
        lutImportError: null,
        lutGradingByProject: { ...prev.lutGradingByProject, [projectId]: nextGrading },
      };
    }
    const syncedProjectId = retouchSyncContext.projectId;
    const current =
      syncedProjectId && prev.lutGradingByProject[syncedProjectId]
        ? prev.lutGradingByProject[syncedProjectId]
        : prev.lutGrading;
    nextGrading = normalizeLutGradingState(updater(current));
    return {
      ...prev,
      lutImportError: null,
      lutGrading: nextGrading,
      ...(syncedProjectId
        ? {
            lutGradingByProject: { ...prev.lutGradingByProject, [syncedProjectId]: nextGrading },
          }
        : {}),
    };
  });
  writePersistedPhotoLutState(state);
  return nextGrading;
}

const MAX_SMART_FILTER_HISTORY = 32;
const smartFilterHistoryByKey = new Map<
  string,
  { undo: SmartFilterStack[]; redo: SmartFilterStack[] }
>();

function getSmartFilterHistoryKey(projectId: string | null | undefined): string {
  return projectId || retouchSyncContext.projectId || "__global__";
}

function getOrCreateSmartFilterHistory(key: string): {
  undo: SmartFilterStack[];
  redo: SmartFilterStack[];
} {
  let bucket = smartFilterHistoryByKey.get(key);
  if (!bucket) {
    bucket = { undo: [], redo: [] };
    smartFilterHistoryByKey.set(key, bucket);
  }
  return bucket;
}

function updateProjectSmartFilterStack(
  projectId: string | null | undefined,
  updater: (current: SmartFilterStack) => SmartFilterStack,
  options?: { recordHistory?: boolean },
): SmartFilterStack {
  let nextStack: SmartFilterStack = createEmptySmartFilterStack();
  let previousStack: SmartFilterStack | null = null;
  setState((prev) => {
    if (projectId) {
      const current = prev.smartFiltersByProject[projectId] ?? createEmptySmartFilterStack();
      previousStack = current;
      nextStack = updater(current);
      return {
        ...prev,
        smartFiltersByProject: { ...prev.smartFiltersByProject, [projectId]: nextStack },
      };
    }
    const syncedProjectId = retouchSyncContext.projectId;
    const current =
      syncedProjectId && prev.smartFiltersByProject[syncedProjectId]
        ? prev.smartFiltersByProject[syncedProjectId]
        : prev.smartFilters;
    previousStack = current;
    nextStack = updater(current);
    return {
      ...prev,
      smartFilters: nextStack,
      ...(syncedProjectId
        ? {
            smartFiltersByProject: { ...prev.smartFiltersByProject, [syncedProjectId]: nextStack },
          }
        : {}),
    };
  });
  if (options?.recordHistory !== false && previousStack && previousStack !== nextStack) {
    const bucket = getOrCreateSmartFilterHistory(getSmartFilterHistoryKey(projectId));
    bucket.undo.push(previousStack);
    if (bucket.undo.length > MAX_SMART_FILTER_HISTORY) {
      bucket.undo.shift();
    }
    bucket.redo = [];
  }
  writePersistedPhotoSmartFiltersState(state);
  return nextStack;
}

export function useEffectivePhotoTool(studio: StudioStateController): {
  activeTool: ExtendedPhotoToolId;
  selectTool: (tool: ExtendedPhotoToolId) => void;
} {
  const proState = usePhotoProState();
  const prevBaseToolRef = useRef<PhotoToolId>(studio.activeTool);

  useEffect(() => {
    if (studio.activeTool !== prevBaseToolRef.current) {
      prevBaseToolRef.current = studio.activeTool;
      if (studio.activeTool !== "select" && getPhotoProState().extendedTool !== null) {
        photoProActions.setExtendedTool(null);
      }
    }
  }, [studio.activeTool]);

  const selectTool = useCallback(
    (tool: ExtendedPhotoToolId) => {
      if (isExtendedOnlyTool(tool)) {
        photoProActions.setExtendedTool(tool);
        if (studio.activeTool !== "select") {
          prevBaseToolRef.current = "select";
          studio.setActiveTool("select");
        }
      } else {
        photoProActions.setExtendedTool(null);
        prevBaseToolRef.current = tool;
        studio.setActiveTool(tool);
      }
    },
    [studio],
  );

  const activeTool: ExtendedPhotoToolId =
    proState.extendedTool !== null ? proState.extendedTool : studio.activeTool;

  return { activeTool, selectTool };
}

export function createDefaultLayerEffect(type: LayerEffectKindDto["type"]): LayerEffectEntryDto {
  const id = `fx_${type}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  switch (type) {
    case "blur":
      return { id, enabled: true, effect: { type: "blur", radius: 6 } };
    case "drop_shadow":
      return {
        id,
        enabled: true,
        effect: {
          type: "drop_shadow",
          offsetX: 8,
          offsetY: 10,
          blurRadius: 14,
          colorHex: "#000000",
          opacity: 0.55,
        },
      };
    case "stroke":
      return {
        id,
        enabled: true,
        effect: {
          type: "stroke",
          width: 4,
          colorHex: "#e6e8ec",
          opacity: 1,
        },
      };
    case "rounded_mask":
      return {
        id,
        enabled: true,
        effect: {
          type: "rounded_mask",
          cornerRadius: 24,
        },
      };
  }
}

export function resolveEffectiveLayerTransform(
  layer: LayerDto_Serialize | null | undefined,
  proState: PhotoProState,
): LayerTransformDto {
  if (!layer) return { ...DEFAULT_LAYER_TRANSFORM };
  const override = proState.layerTransforms[layer.id];
  const base = override ?? layer.transform ?? DEFAULT_LAYER_TRANSFORM;
  return {
    offsetX: base.offsetX ?? 0,
    offsetY: base.offsetY ?? 0,
    scaleX: base.scaleX ?? 1,
    scaleY: base.scaleY ?? 1,
    rotationDeg: base.rotationDeg ?? 0,
    flipX: Boolean(base.flipX),
    flipY: Boolean(base.flipY),
  };
}

export function resolveEffectiveLayerEffects(
  layer: LayerDto_Serialize | null | undefined,
  proState: PhotoProState,
): LayerEffectEntryDto[] {
  if (!layer) return [];
  const override = proState.layerEffects[layer.id];
  if (override) return override;
  return layer.effects ?? [];
}

export function resolveLayerStyle(
  proState: PhotoProState,
  layerId?: string | null,
): LayerStyleConfig {
  if (layerId && proState.layerStyles[layerId]) {
    return proState.layerStyles[layerId];
  }
  return createDefaultLayerStyleConfig();
}

export function hasActiveStyleForLayer(proState: PhotoProState, layerId?: string | null): boolean {
  if (!layerId) return false;
  const config = proState.layerStyles[layerId];
  return Boolean(config && hasActiveLayerStyles(config));
}

export function countEnabledStylesForLayer(
  proState: PhotoProState,
  layerId?: string | null,
): number {
  if (!layerId) return 0;
  const config = proState.layerStyles[layerId];
  return config ? countEnabledLayerStyles(config) : 0;
}

export function resolveLayerLiquify(
  proState: PhotoProState,
  layerId?: string | null,
  projectId?: string | null,
): LiquifyConfig {
  if (projectId && layerId && proState.layerLiquifyByProject[projectId]?.[layerId]) {
    return proState.layerLiquifyByProject[projectId][layerId];
  }
  if (layerId && proState.layerLiquify[layerId]) {
    return proState.layerLiquify[layerId];
  }
  return createDefaultLiquifyConfig();
}

export function resolveProjectLiquifyMap(
  proState: PhotoProState,
  projectId?: string | null,
): Readonly<Record<string, LiquifyConfig>> {
  if (projectId && proState.layerLiquifyByProject[projectId]) {
    return {
      ...proState.layerLiquify,
      ...proState.layerLiquifyByProject[projectId],
    };
  }
  return proState.layerLiquify;
}

export function hasActiveLiquifyForLayer(
  proState: PhotoProState,
  layerId?: string | null,
  projectId?: string | null,
): boolean {
  if (!layerId) return false;
  return hasActiveLiquify(resolveLayerLiquify(proState, layerId, projectId));
}

function updateLayerLiquifyConfig(
  layerId: string,
  projectId: string | null | undefined,
  updater: (current: LiquifyConfig) => LiquifyConfig,
): LiquifyConfig {
  let nextConfig: LiquifyConfig = createDefaultLiquifyConfig();
  setState((prev) => {
    if (projectId) {
      const projectMap = prev.layerLiquifyByProject[projectId] ?? {};
      const current = projectMap[layerId] ?? createDefaultLiquifyConfig();
      nextConfig = normalizeLiquifyConfig(updater(current));
      return {
        ...prev,
        layerLiquifyByProject: {
          ...prev.layerLiquifyByProject,
          [projectId]: {
            ...projectMap,
            [layerId]: nextConfig,
          },
        },
      };
    }
    const syncedProjectId = retouchSyncContext.projectId;
    const current =
      (syncedProjectId && prev.layerLiquifyByProject[syncedProjectId]?.[layerId]) ||
      prev.layerLiquify[layerId] ||
      createDefaultLiquifyConfig();
    nextConfig = normalizeLiquifyConfig(updater(current));
    return {
      ...prev,
      layerLiquify: {
        ...prev.layerLiquify,
        [layerId]: nextConfig,
      },
      ...(syncedProjectId
        ? {
            layerLiquifyByProject: {
              ...prev.layerLiquifyByProject,
              [syncedProjectId]: {
                ...(prev.layerLiquifyByProject[syncedProjectId] ?? {}),
                [layerId]: nextConfig,
              },
            },
          }
        : {}),
    };
  });
  writePersistedPhotoLiquifyState(state);
  return cloneLiquifyConfig(nextConfig);
}

export function resolveLayerPerspectiveWarp(
  proState: PhotoProState,
  layerId?: string | null,
  projectId?: string | null,
): PerspectiveWarpConfig {
  if (projectId && layerId && proState.layerPerspectiveWarpByProject[projectId]?.[layerId]) {
    return proState.layerPerspectiveWarpByProject[projectId][layerId];
  }
  if (layerId && proState.layerPerspectiveWarp[layerId]) {
    return proState.layerPerspectiveWarp[layerId];
  }
  return createDefaultPerspectiveWarpConfig();
}

export function resolveProjectPerspectiveWarpMap(
  proState: PhotoProState,
  projectId?: string | null,
): Readonly<Record<string, PerspectiveWarpConfig>> {
  if (projectId && proState.layerPerspectiveWarpByProject[projectId]) {
    return {
      ...proState.layerPerspectiveWarp,
      ...proState.layerPerspectiveWarpByProject[projectId],
    };
  }
  return proState.layerPerspectiveWarp;
}

export function hasActivePerspectiveWarpForLayer(
  proState: PhotoProState,
  layerId?: string | null,
  projectId?: string | null,
): boolean {
  if (!layerId) return false;
  return hasActivePerspectiveWarp(resolveLayerPerspectiveWarp(proState, layerId, projectId));
}

function updateLayerPerspectiveWarpConfig(
  layerId: string,
  projectId: string | null | undefined,
  updater: (current: PerspectiveWarpConfig) => PerspectiveWarpConfig,
): PerspectiveWarpConfig {
  let nextConfig: PerspectiveWarpConfig = createDefaultPerspectiveWarpConfig();
  setState((prev) => {
    if (projectId) {
      const projectMap = prev.layerPerspectiveWarpByProject[projectId] ?? {};
      const current = projectMap[layerId] ?? createDefaultPerspectiveWarpConfig();
      nextConfig = normalizePerspectiveWarpConfig(updater(current));
      return {
        ...prev,
        layerPerspectiveWarpByProject: {
          ...prev.layerPerspectiveWarpByProject,
          [projectId]: {
            ...projectMap,
            [layerId]: nextConfig,
          },
        },
      };
    }
    const syncedProjectId = retouchSyncContext.projectId;
    const current =
      (syncedProjectId && prev.layerPerspectiveWarpByProject[syncedProjectId]?.[layerId]) ||
      prev.layerPerspectiveWarp[layerId] ||
      createDefaultPerspectiveWarpConfig();
    nextConfig = normalizePerspectiveWarpConfig(updater(current));
    return {
      ...prev,
      layerPerspectiveWarp: {
        ...prev.layerPerspectiveWarp,
        [layerId]: nextConfig,
      },
      ...(syncedProjectId
        ? {
            layerPerspectiveWarpByProject: {
              ...prev.layerPerspectiveWarpByProject,
              [syncedProjectId]: {
                ...(prev.layerPerspectiveWarpByProject[syncedProjectId] ?? {}),
                [layerId]: nextConfig,
              },
            },
          }
        : {}),
    };
  });
  writePersistedPhotoPerspectiveWarpState(state);
  return clonePerspectiveWarpConfig(nextConfig);
}

export function resolveLayerPenCutout(
  proState: PhotoProState,
  layerId?: string | null,
  projectId?: string | null,
): PenCutoutConfig {
  if (projectId && layerId && proState.layerPenCutoutByProject[projectId]?.[layerId]) {
    return proState.layerPenCutoutByProject[projectId][layerId];
  }
  if (layerId && proState.layerPenCutout[layerId]) {
    return proState.layerPenCutout[layerId];
  }
  return createDefaultPenCutoutConfig();
}

export function resolveProjectPenCutoutMap(
  proState: PhotoProState,
  projectId?: string | null,
): Readonly<Record<string, PenCutoutConfig>> {
  if (projectId && proState.layerPenCutoutByProject[projectId]) {
    return {
      ...proState.layerPenCutout,
      ...proState.layerPenCutoutByProject[projectId],
    };
  }
  return proState.layerPenCutout;
}

export function hasActivePenCutoutForLayer(
  proState: PhotoProState,
  layerId?: string | null,
  projectId?: string | null,
): boolean {
  if (!layerId) return false;
  return hasActivePenCutout(resolveLayerPenCutout(proState, layerId, projectId));
}

function updateLayerPenCutoutConfig(
  layerId: string,
  projectId: string | null | undefined,
  updater: (current: PenCutoutConfig) => PenCutoutConfig,
): PenCutoutConfig {
  let nextConfig: PenCutoutConfig = createDefaultPenCutoutConfig();
  setState((prev) => {
    if (projectId) {
      const projectMap = prev.layerPenCutoutByProject[projectId] ?? {};
      const current = projectMap[layerId] ?? createDefaultPenCutoutConfig();
      nextConfig = normalizePenCutoutConfig(updater(current));
      return {
        ...prev,
        layerPenCutoutByProject: {
          ...prev.layerPenCutoutByProject,
          [projectId]: {
            ...projectMap,
            [layerId]: nextConfig,
          },
        },
      };
    }
    const syncedProjectId = retouchSyncContext.projectId;
    const current =
      (syncedProjectId && prev.layerPenCutoutByProject[syncedProjectId]?.[layerId]) ||
      prev.layerPenCutout[layerId] ||
      createDefaultPenCutoutConfig();
    nextConfig = normalizePenCutoutConfig(updater(current));
    return {
      ...prev,
      layerPenCutout: {
        ...prev.layerPenCutout,
        [layerId]: nextConfig,
      },
      ...(syncedProjectId
        ? {
            layerPenCutoutByProject: {
              ...prev.layerPenCutoutByProject,
              [syncedProjectId]: {
                ...(prev.layerPenCutoutByProject[syncedProjectId] ?? {}),
                [layerId]: nextConfig,
              },
            },
          }
        : {}),
    };
  });
  writePersistedPhotoPenCutoutState(state);
  return clonePenCutoutConfig(nextConfig);
}

export function resolveLayerGroundReflection(
  proState: PhotoProState,
  layerId?: string | null,
  projectId?: string | null,
): GroundReflectionConfig {
  if (projectId && layerId && proState.layerGroundReflectionByProject[projectId]?.[layerId]) {
    return proState.layerGroundReflectionByProject[projectId][layerId];
  }
  if (layerId && proState.layerGroundReflection[layerId]) {
    return proState.layerGroundReflection[layerId];
  }
  return createDefaultGroundReflectionConfig();
}

export function resolveProjectGroundReflectionMap(
  proState: PhotoProState,
  projectId?: string | null,
): Readonly<Record<string, GroundReflectionConfig>> {
  if (projectId && proState.layerGroundReflectionByProject[projectId]) {
    return {
      ...proState.layerGroundReflection,
      ...proState.layerGroundReflectionByProject[projectId],
    };
  }
  return proState.layerGroundReflection;
}

export function hasActiveGroundReflectionForLayer(
  proState: PhotoProState,
  layerId?: string | null,
  projectId?: string | null,
): boolean {
  if (!layerId) return false;
  return hasActiveGroundReflection(resolveLayerGroundReflection(proState, layerId, projectId));
}

function updateLayerGroundReflectionConfig(
  layerId: string,
  projectId: string | null | undefined,
  updater: (current: GroundReflectionConfig) => GroundReflectionConfig,
): GroundReflectionConfig {
  let nextConfig: GroundReflectionConfig = createDefaultGroundReflectionConfig();
  setState((prev) => {
    if (projectId) {
      const projectMap = prev.layerGroundReflectionByProject[projectId] ?? {};
      const current = projectMap[layerId] ?? createDefaultGroundReflectionConfig();
      nextConfig = normalizeGroundReflectionConfig(updater(current));
      return {
        ...prev,
        layerGroundReflectionByProject: {
          ...prev.layerGroundReflectionByProject,
          [projectId]: {
            ...projectMap,
            [layerId]: nextConfig,
          },
        },
      };
    }
    const syncedProjectId = retouchSyncContext.projectId;
    const current =
      (syncedProjectId && prev.layerGroundReflectionByProject[syncedProjectId]?.[layerId]) ||
      prev.layerGroundReflection[layerId] ||
      createDefaultGroundReflectionConfig();
    nextConfig = normalizeGroundReflectionConfig(updater(current));
    return {
      ...prev,
      layerGroundReflection: {
        ...prev.layerGroundReflection,
        [layerId]: nextConfig,
      },
      ...(syncedProjectId
        ? {
            layerGroundReflectionByProject: {
              ...prev.layerGroundReflectionByProject,
              [syncedProjectId]: {
                ...(prev.layerGroundReflectionByProject[syncedProjectId] ?? {}),
                [layerId]: nextConfig,
              },
            },
          }
        : {}),
    };
  });
  writePersistedPhotoGroundReflectionState(state);
  return cloneGroundReflectionConfig(nextConfig);
}

export function resolveLayerBlendIf(
  proState: PhotoProState,
  layerId?: string | null,
  projectId?: string | null,
): BlendIfConfig {
  if (projectId && layerId && proState.layerBlendIfByProject[projectId]?.[layerId]) {
    return proState.layerBlendIfByProject[projectId][layerId];
  }
  if (layerId && proState.layerBlendIf[layerId]) {
    return proState.layerBlendIf[layerId];
  }
  return createDefaultBlendIfConfig();
}

export function resolveProjectBlendIfMap(
  proState: PhotoProState,
  projectId?: string | null,
): Readonly<Record<string, BlendIfConfig>> {
  if (projectId && proState.layerBlendIfByProject[projectId]) {
    return {
      ...proState.layerBlendIf,
      ...proState.layerBlendIfByProject[projectId],
    };
  }
  return proState.layerBlendIf;
}

export function hasActiveBlendIfForLayer(
  proState: PhotoProState,
  layerId?: string | null,
  projectId?: string | null,
): boolean {
  if (!layerId) return false;
  return hasActiveBlendIf(resolveLayerBlendIf(proState, layerId, projectId));
}

function updateLayerBlendIfConfig(
  layerId: string,
  projectId: string | null | undefined,
  updater: (current: BlendIfConfig) => BlendIfConfig,
): BlendIfConfig {
  let nextConfig: BlendIfConfig = createDefaultBlendIfConfig();
  setState((prev) => {
    if (projectId) {
      const projectMap = prev.layerBlendIfByProject[projectId] ?? {};
      const current = projectMap[layerId] ?? createDefaultBlendIfConfig();
      nextConfig = normalizeBlendIfConfig(updater(current));
      return {
        ...prev,
        layerBlendIfByProject: {
          ...prev.layerBlendIfByProject,
          [projectId]: {
            ...projectMap,
            [layerId]: nextConfig,
          },
        },
      };
    }
    const syncedProjectId = retouchSyncContext.projectId;
    const current =
      (syncedProjectId && prev.layerBlendIfByProject[syncedProjectId]?.[layerId]) ||
      prev.layerBlendIf[layerId] ||
      createDefaultBlendIfConfig();
    nextConfig = normalizeBlendIfConfig(updater(current));
    return {
      ...prev,
      layerBlendIf: {
        ...prev.layerBlendIf,
        [layerId]: nextConfig,
      },
      ...(syncedProjectId
        ? {
            layerBlendIfByProject: {
              ...prev.layerBlendIfByProject,
              [syncedProjectId]: {
                ...(prev.layerBlendIfByProject[syncedProjectId] ?? {}),
                [layerId]: nextConfig,
              },
            },
          }
        : {}),
    };
  });
  writePersistedPhotoBlendIfState(state);
  return cloneBlendIfConfig(nextConfig);
}

export type EffectivePhotoProjectSlice = Pick<
  PhotoProState,
  | "tauriSnapshotOverride"
  | "removedLayerIds"
  | "layerTransforms"
  | "layerEffects"
  | "layerTextSpecs"
  | "layerShapeSpecs"
>;

export function resolveEffectiveProject(
  project: ProjectSnapshotDto_Serialize | null,
  proState: EffectivePhotoProjectSlice,
): ProjectSnapshotDto_Serialize | null {
  if (!project) return proState.tauriSnapshotOverride;

  const baseProject =
    proState.tauriSnapshotOverride &&
    proState.tauriSnapshotOverride.id === project.id &&
    proState.tauriSnapshotOverride.revision >= project.revision
      ? proState.tauriSnapshotOverride
      : project;

  let layersChanged = false;
  const effectiveLayers: typeof baseProject.layers = [];
  for (const layer of baseProject.layers) {
    if (proState.removedLayerIds[layer.id]) {
      layersChanged = true;
      continue;
    }
    const transformOverride = proState.layerTransforms[layer.id];
    const effectsOverride = proState.layerEffects[layer.id];
    const textSpecOverride = proState.layerTextSpecs[layer.id];
    const shapeSpecOverride = proState.layerShapeSpecs[layer.id];
    if (!transformOverride && !effectsOverride && !textSpecOverride && !shapeSpecOverride) {
      effectiveLayers.push(layer);
      continue;
    }
    layersChanged = true;
    effectiveLayers.push({
      ...layer,
      ...(transformOverride ? { transform: transformOverride } : {}),
      ...(effectsOverride ? { effects: effectsOverride } : {}),
      ...(textSpecOverride ? { textSpec: textSpecOverride } : {}),
      ...(shapeSpecOverride ? { shapeSpec: shapeSpecOverride } : {}),
    });
  }

  if (!layersChanged) {
    return baseProject;
  }

  return {
    ...baseProject,
    layers: effectiveLayers,
  };
}

export function useEffectivePhotoProject(
  project: ProjectSnapshotDto_Serialize | null,
  proState: PhotoProState,
): ProjectSnapshotDto_Serialize | null {
  const {
    tauriSnapshotOverride,
    removedLayerIds,
    layerTransforms,
    layerEffects,
    layerTextSpecs,
    layerShapeSpecs,
  } = proState;
  return useMemo(
    () =>
      resolveEffectiveProject(project, {
        tauriSnapshotOverride,
        removedLayerIds,
        layerTransforms,
        layerEffects,
        layerTextSpecs,
        layerShapeSpecs,
      }),
    [
      project,
      tauriSnapshotOverride,
      removedLayerIds,
      layerTransforms,
      layerEffects,
      layerTextSpecs,
      layerShapeSpecs,
    ],
  );
}

export const photoProActions = {
  setRetouchSyncContext(context: PhotoRetouchSyncContext): void {
    retouchSyncContext = { ...context };
  },
  setRetouchIpcBridge(bridge: PhotoRetouchIpcBridge | null): void {
    retouchIpcBridge = bridge;
  },
  setExtendedTool(tool: Exclude<ExtendedPhotoToolId, PhotoToolId> | null): void {
    setState((prev) => (prev.extendedTool === tool ? prev : { ...prev, extendedTool: tool }));
  },
  setMarqueeShape(shape: SelectionShape): void {
    let nextSelection: SelectionRegion | null = null;
    setState((prev) => {
      nextSelection = prev.selection ? { ...prev.selection, shape } : null;
      return {
        ...prev,
        marqueeShape: shape,
        selection: nextSelection,
      };
    });
    if (nextSelection) {
      syncSelectionToBackend(nextSelection);
    }
  },
  setMarqueeFeatherPx(featherPx: number): void {
    const clamped = clampFeatherPx(featherPx);
    let nextSelection: SelectionRegion | null = null;
    setState((prev) => {
      nextSelection = prev.selection ? { ...prev.selection, featherPx: clamped } : null;
      return {
        ...prev,
        marqueeFeatherPx: clamped,
        selection: nextSelection,
      };
    });
    if (nextSelection) {
      syncSelectionToBackend(nextSelection);
    }
  },
  setSelection(selection: SelectionRegion | null): void {
    setState((prev) => ({ ...prev, selection, pathSelectionMask: null }));
    syncSelectionToBackend(selection);
  },
  applySelectionWithMask(
    selection: SelectionRegion | null,
    pathSelectionMask: PathSelectionMaskState | null,
  ): void {
    setState((prev) => ({ ...prev, selection, pathSelectionMask }));
    syncSelectionToBackend(selection);
  },
  setLayerSelectionMask(layerId: string, mask: LayerSelectionMaskOverlay | null): void {
    if (!layerId) return;
    setState((prev) => {
      const next = { ...prev.layerSelectionMasks };
      if (mask) {
        next[layerId] = {
          width: mask.width,
          height: mask.height,
          alphaMask: new Uint8Array(mask.alphaMask),
          sourceChannelId: mask.sourceChannelId,
          sourceChannelName: mask.sourceChannelName,
        };
      } else {
        delete next[layerId];
      }
      return { ...prev, layerSelectionMasks: next };
    });
  },
  clearLayerSelectionMask(layerId: string): void {
    if (!layerId) return;
    setState((prev) => {
      if (!(layerId in prev.layerSelectionMasks)) return prev;
      const next = { ...prev.layerSelectionMasks };
      delete next[layerId];
      return { ...prev, layerSelectionMasks: next };
    });
  },
  clearSelection(): void {
    setState((prev) => ({ ...prev, selection: null, pathSelectionMask: null }));
    syncSelectionToBackend(null);
  },
  addPenAnchor(
    x: number,
    y: number,
    options?: { id?: string; inHandle?: Point2D | null; outHandle?: Point2D | null },
  ): VectorAnchorPoint {
    const anchor = createVectorAnchor(x, y, options);
    setState((prev) => {
      const basePath =
        prev.draftPenPath ??
        createVectorPenPath([], {
          id: nextPenPathId(),
          closed: false,
          fillRule: prev.pathFillRule,
        });
      return {
        ...prev,
        draftPenPath: addAnchorToPath(basePath, anchor),
        committedPenPath: null,
        draftLasso: null,
        committedLasso: null,
      };
    });
    return anchor;
  },
  dragPenAnchorHandle(
    anchorId: string,
    outHandleX: number,
    outHandleY: number,
    options?: { symmetric?: boolean },
  ): void {
    const symmetric = options?.symmetric !== false;
    const applyDrag = (path: VectorPenPath): VectorPenPath => {
      const target = path.anchors.find((item) => item.id === anchorId);
      if (!target) return path;
      const outHandle: Point2D = { x: outHandleX, y: outHandleY };
      const inHandle: Point2D | null = symmetric
        ? {
            x: target.x * 2 - outHandleX,
            y: target.y * 2 - outHandleY,
          }
        : target.inHandle;
      return updateAnchorHandlesInPath(path, anchorId, { inHandle, outHandle });
    };
    setState((prev) => {
      if (prev.draftPenPath?.anchors.some((item) => item.id === anchorId)) {
        return { ...prev, draftPenPath: applyDrag(prev.draftPenPath) };
      }
      if (prev.committedPenPath?.anchors.some((item) => item.id === anchorId)) {
        return { ...prev, committedPenPath: applyDrag(prev.committedPenPath) };
      }
      return prev;
    });
  },
  updatePenAnchorHandles(
    anchorId: string,
    handles: { inHandle?: Point2D | null; outHandle?: Point2D | null },
  ): void {
    setState((prev) => {
      if (prev.draftPenPath?.anchors.some((item) => item.id === anchorId)) {
        return {
          ...prev,
          draftPenPath: updateAnchorHandlesInPath(prev.draftPenPath, anchorId, handles),
        };
      }
      if (prev.committedPenPath?.anchors.some((item) => item.id === anchorId)) {
        return {
          ...prev,
          committedPenPath: updateAnchorHandlesInPath(prev.committedPenPath, anchorId, handles),
        };
      }
      return prev;
    });
  },
  movePenAnchor(anchorId: string, dx: number, dy: number): void {
    setState((prev) => {
      if (prev.draftPenPath?.anchors.some((item) => item.id === anchorId)) {
        return {
          ...prev,
          draftPenPath: moveAnchorInPath(prev.draftPenPath, anchorId, dx, dy),
        };
      }
      if (prev.committedPenPath?.anchors.some((item) => item.id === anchorId)) {
        return {
          ...prev,
          committedPenPath: moveAnchorInPath(prev.committedPenPath, anchorId, dx, dy),
        };
      }
      return prev;
    });
  },
  removeLastPenAnchor(): void {
    setState((prev) => {
      if (!prev.draftPenPath || prev.draftPenPath.anchors.length === 0) return prev;
      const last = prev.draftPenPath.anchors[prev.draftPenPath.anchors.length - 1];
      const next = removeAnchorFromPath(prev.draftPenPath, last.id);
      return {
        ...prev,
        draftPenPath: next.anchors.length > 0 ? next : null,
      };
    });
  },
  commitPenPath(): VectorPenPath | null {
    let committed: VectorPenPath | null = null;
    setState((prev) => {
      if (!isPenPathClosable(prev.draftPenPath) || !prev.draftPenPath) {
        return prev;
      }
      committed = toggleVectorPathClosed(prev.draftPenPath, true);
      return {
        ...prev,
        draftPenPath: null,
        committedPenPath: committed,
        draftLasso: null,
        committedLasso: null,
      };
    });
    return committed;
  },
  startFreehandLasso(point: Point2D): void {
    setState((prev) => ({
      ...prev,
      draftPenPath: null,
      committedPenPath: null,
      draftLasso: {
        mode: "freehand",
        points: [{ x: point.x, y: point.y }],
      },
      committedLasso: null,
    }));
  },
  appendLassoPoint(point: Point2D): void {
    setState((prev) => {
      if (!prev.draftLasso) return prev;
      const last = prev.draftLasso.points[prev.draftLasso.points.length - 1];
      if (last && Math.hypot(point.x - last.x, point.y - last.y) < 0.5) {
        return prev;
      }
      return {
        ...prev,
        draftLasso: {
          ...prev.draftLasso,
          points: [...prev.draftLasso.points, { x: point.x, y: point.y }],
        },
      };
    });
  },
  commitFreehandLasso(options?: { simplifyEpsilonPx?: number }): LassoSelectionPath | null {
    let committed: LassoSelectionPath | null = null;
    setState((prev) => {
      if (prev.draftLasso?.mode !== "freehand") return prev;
      const lasso = createFreehandLassoSelection(prev.draftLasso.points, {
        simplifyEpsilonPx: options?.simplifyEpsilonPx ?? 1.5,
        featherPx: prev.pathFeatherPx,
        fillRule: prev.pathFillRule,
      });
      if (!lasso.closed) {
        return { ...prev, draftLasso: null };
      }
      committed = lasso;
      return {
        ...prev,
        draftPenPath: null,
        committedPenPath: null,
        draftLasso: null,
        committedLasso: lasso,
      };
    });
    return committed;
  },
  addPolygonalLassoVertex(point: Point2D): void {
    setState((prev) => {
      if (prev.draftLasso && prev.draftLasso.mode === "polygonal") {
        const last = prev.draftLasso.points[prev.draftLasso.points.length - 1];
        if (last && Math.hypot(point.x - last.x, point.y - last.y) < 1) {
          return prev;
        }
        return {
          ...prev,
          draftLasso: {
            mode: "polygonal",
            points: [...prev.draftLasso.points, { x: point.x, y: point.y }],
          },
        };
      }
      return {
        ...prev,
        draftPenPath: null,
        committedPenPath: null,
        committedLasso: null,
        draftLasso: {
          mode: "polygonal",
          points: [{ x: point.x, y: point.y }],
        },
      };
    });
  },
  removeLastLassoVertex(): void {
    setState((prev) => {
      if (!prev.draftLasso || prev.draftLasso.points.length === 0) return prev;
      const nextPoints = prev.draftLasso.points.slice(0, -1);
      return {
        ...prev,
        draftLasso:
          nextPoints.length > 0 ? { mode: prev.draftLasso.mode, points: nextPoints } : null,
      };
    });
  },
  commitPolygonalLasso(): LassoSelectionPath | null {
    let committed: LassoSelectionPath | null = null;
    setState((prev) => {
      if (prev.draftLasso?.mode !== "polygonal") return prev;
      const lasso = createPolygonalLassoSelection(prev.draftLasso.points, {
        closed: true,
        featherPx: prev.pathFeatherPx,
        fillRule: prev.pathFillRule,
      });
      if (!lasso.closed) {
        return { ...prev, draftLasso: null };
      }
      committed = lasso;
      return {
        ...prev,
        draftPenPath: null,
        committedPenPath: null,
        draftLasso: null,
        committedLasso: lasso,
      };
    });
    return committed;
  },
  setPathFeatherPx(featherPx: number): void {
    const clamped = clampFeatherPx(featherPx);
    let syncedSelection: SelectionRegion | null = null;
    let shouldSyncSelection = false;
    setState((prev) => {
      const nextCommittedLasso = prev.committedLasso
        ? { ...prev.committedLasso, featherPx: clamped }
        : null;
      const draftState: PhotoProState = {
        ...prev,
        pathFeatherPx: clamped,
        committedLasso: nextCommittedLasso,
      };
      let nextMask = prev.pathSelectionMask;
      let nextSelection = prev.selection;
      if (prev.pathSelectionMask) {
        const rebuilt = buildPathSelectionMaskFromState(
          draftState,
          prev.pathSelectionMask.width,
          prev.pathSelectionMask.height,
          clamped,
          prev.pathFillRule,
        );
        if (rebuilt) {
          nextMask = rebuilt;
          nextSelection = prev.selection
            ? { ...prev.selection, featherPx: clamped }
            : {
                shape: "rect",
                x: rebuilt.bounds.x,
                y: rebuilt.bounds.y,
                width: Math.max(2, rebuilt.bounds.width),
                height: Math.max(2, rebuilt.bounds.height),
                featherPx: clamped,
              };
          syncedSelection = nextSelection;
          shouldSyncSelection = true;
        }
      }
      return {
        ...draftState,
        pathSelectionMask: nextMask,
        selection: nextSelection,
      };
    });
    if (shouldSyncSelection) {
      syncSelectionToBackend(syncedSelection);
    }
  },
  setPathFillRule(fillRule: PathFillRule): void {
    setState((prev) => {
      const nextDraftPen = prev.draftPenPath ? { ...prev.draftPenPath, fillRule } : null;
      const nextCommittedPen = prev.committedPenPath
        ? { ...prev.committedPenPath, fillRule }
        : null;
      const nextCommittedLasso = prev.committedLasso ? { ...prev.committedLasso, fillRule } : null;
      const draftState: PhotoProState = {
        ...prev,
        pathFillRule: fillRule,
        draftPenPath: nextDraftPen,
        committedPenPath: nextCommittedPen,
        committedLasso: nextCommittedLasso,
      };
      const nextMask = prev.pathSelectionMask
        ? buildPathSelectionMaskFromState(
            draftState,
            prev.pathSelectionMask.width,
            prev.pathSelectionMask.height,
            prev.pathFeatherPx,
            fillRule,
          )
        : null;
      return {
        ...draftState,
        pathSelectionMask: nextMask,
      };
    });
  },
  convertCommittedPathToSelectionMask(
    canvasWidth: number,
    canvasHeight: number,
    options?: { featherPx?: number; fillRule?: PathFillRule },
  ): PathSelectionMaskState | null {
    let createdMask: PathSelectionMaskState | null = null;
    let nextSelection: SelectionRegion | null = null;
    setState((prev) => {
      const featherPx =
        options?.featherPx !== undefined ? clampFeatherPx(options.featherPx) : prev.pathFeatherPx;
      const fillRule = options?.fillRule ?? prev.pathFillRule;
      const mask = buildPathSelectionMaskFromState(
        prev,
        canvasWidth,
        canvasHeight,
        featherPx,
        fillRule,
      );
      if (!mask) return prev;
      createdMask = mask;
      nextSelection = {
        shape: "rect",
        x: mask.bounds.x,
        y: mask.bounds.y,
        width: Math.max(2, mask.bounds.width),
        height: Math.max(2, mask.bounds.height),
        featherPx: mask.featherPx,
      };
      return {
        ...prev,
        pathFeatherPx: featherPx,
        pathFillRule: fillRule,
        committedLasso: prev.committedLasso
          ? { ...prev.committedLasso, featherPx, fillRule }
          : null,
        pathSelectionMask: mask,
        selection: nextSelection,
      };
    });
    if (nextSelection) {
      syncSelectionToBackend(nextSelection);
    }
    return createdMask;
  },
  cancelDraftPath(): void {
    setState((prev) => ({
      ...prev,
      draftPenPath: null,
      draftLasso: null,
    }));
  },
  clearVectorPaths(options?: { keepSelectionMask?: boolean }): void {
    let clearedSelection = false;
    setState((prev) => {
      const clearMask = options?.keepSelectionMask !== true;
      const hadPathMask = prev.pathSelectionMask !== null;
      if (clearMask && hadPathMask) {
        clearedSelection = true;
      }
      return {
        ...prev,
        draftPenPath: null,
        committedPenPath: null,
        draftLasso: null,
        committedLasso: null,
        ...(clearMask
          ? {
              pathSelectionMask: null,
              selection: hadPathMask ? null : prev.selection,
            }
          : {}),
      };
    });
    if (clearedSelection) {
      syncSelectionToBackend(null);
    }
  },
  setSampledColor(
    sampledColor: SampledPixelColor | null,
    options?: { fromBackend?: boolean },
  ): void {
    setState((prev) => ({ ...prev, sampledColor }));
    if (sampledColor && !options?.fromBackend) {
      syncSamplePhotoPixelFromBackend(sampledColor);
    }
  },
  setForegroundHex(hex: string): void {
    setState((prev) => ({ ...prev, foregroundHex: hex.toUpperCase() }));
  },
  setBackgroundHex(hex: string): void {
    setState((prev) => ({ ...prev, backgroundHex: hex.toUpperCase() }));
  },
  swapFgBgColors(): void {
    setState((prev) => ({
      ...prev,
      foregroundHex: prev.backgroundHex,
      backgroundHex: prev.foregroundHex,
    }));
  },
  resetFgBgColors(): void {
    setState((prev) => ({
      ...prev,
      foregroundHex: "#E6E8EC",
      backgroundHex: "#141518",
    }));
  },
  setBrushSettings(patch: { radiusPx?: number; opacity?: number; hardness?: number }): void {
    setState((prev) => {
      const clamped = clampBrushSettings(
        patch.radiusPx ?? prev.brushRadiusPx,
        patch.opacity ?? prev.brushOpacity,
        patch.hardness ?? prev.brushHardness,
      );
      return {
        ...prev,
        brushRadiusPx: clamped.radiusPx,
        brushOpacity: clamped.opacity,
        brushHardness: clamped.hardness,
      };
    });
  },
  setMaskMode(maskMode: "mask_hide" | "mask_reveal"): void {
    setState((prev) => ({ ...prev, maskMode }));
  },
  toggleMaskMode(): void {
    setState((prev) => ({
      ...prev,
      maskMode: prev.maskMode === "mask_hide" ? "mask_reveal" : "mask_hide",
    }));
  },
  getLayerMaskOptions(layerId: string): LayerMaskDisplayState {
    return state.layerMaskOptions[layerId] ?? DEFAULT_LAYER_MASK_DISPLAY_STATE;
  },
  toggleLayerMaskDisabled(layerId: string): void {
    setState((prev) => {
      const current = prev.layerMaskOptions[layerId] ?? DEFAULT_LAYER_MASK_DISPLAY_STATE;
      return {
        ...prev,
        layerMaskOptions: {
          ...prev.layerMaskOptions,
          [layerId]: { ...current, disabled: !current.disabled },
        },
      };
    });
  },
  toggleLayerMaskInverted(layerId: string): void {
    setState((prev) => {
      const current = prev.layerMaskOptions[layerId] ?? DEFAULT_LAYER_MASK_DISPLAY_STATE;
      return {
        ...prev,
        layerMaskOptions: {
          ...prev.layerMaskOptions,
          [layerId]: { ...current, inverted: !current.inverted },
        },
      };
    });
  },
  toggleLayerMaskRubylith(layerId: string): void {
    setState((prev) => {
      const current = prev.layerMaskOptions[layerId] ?? DEFAULT_LAYER_MASK_DISPLAY_STATE;
      return {
        ...prev,
        layerMaskOptions: {
          ...prev.layerMaskOptions,
          [layerId]: { ...current, overlayRubylith: !current.overlayRubylith },
        },
      };
    });
  },
  clearLayerMaskStrokes(layerId: string): void {
    setState((prev) => {
      const nextMaskOptions = { ...prev.layerMaskOptions };
      delete nextMaskOptions[layerId];
      return {
        ...prev,
        layerMaskOptions: nextMaskOptions,
        strokes: prev.strokes.filter(
          (stroke) =>
            !(
              stroke.layerId === layerId &&
              (stroke.mode === "mask_hide" || stroke.mode === "mask_reveal")
            ),
        ),
      };
    });
  },
  appendBrushStroke(stroke: BrushStrokeRecord): void {
    setState((prev) => ({ ...prev, strokes: [...prev.strokes, stroke] }));
    syncAppendBrushStrokeToBackend(stroke);
  },
  undoBrushStroke(): void {
    setState((prev) => ({ ...prev, strokes: prev.strokes.slice(0, -1) }));
  },
  clearBrushStrokes(): void {
    setState((prev) => ({ ...prev, strokes: [] }));
    syncClearBrushStrokesToBackend();
  },
  appendHealingPatch(patch: SpotHealingPatchRecord): void {
    setState((prev) => ({ ...prev, healingPatches: [...prev.healingPatches, patch] }));
  },
  undoHealingPatch(): void {
    setState((prev) => ({ ...prev, healingPatches: prev.healingPatches.slice(0, -1) }));
  },
  clearHealingPatches(): void {
    setState((prev) => ({ ...prev, healingPatches: [] }));
  },
  setCloneSource(source: CloneStampSource | null): void {
    setState((prev) => ({
      ...prev,
      cloneSource: source ? { x: Math.round(source.x), y: Math.round(source.y) } : null,
    }));
  },
  appendCloneStroke(stroke: CloneStampStrokeRecord): void {
    setState((prev) => ({ ...prev, cloneStrokes: [...prev.cloneStrokes, stroke] }));
  },
  undoCloneStroke(): void {
    setState((prev) => ({ ...prev, cloneStrokes: prev.cloneStrokes.slice(0, -1) }));
  },
  clearCloneStrokes(): void {
    setState((prev) => ({ ...prev, cloneStrokes: [] }));
  },
  addGuide(axis: RulerGuideAxis, positionPx: number, id?: string): RulerGuideLine {
    const safePos = Number.isFinite(positionPx) ? Math.round(positionPx) : 0;
    const guide: RulerGuideLine = {
      id:
        id ?? `guide_${axis}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      axis,
      positionPx: safePos,
    };
    setState((prev) => ({ ...prev, guides: [...prev.guides, guide] }));
    return guide;
  },
  moveGuide(id: string, positionPx: number): void {
    const safePos = Number.isFinite(positionPx) ? Math.round(positionPx) : 0;
    setState((prev) => ({
      ...prev,
      guides: prev.guides.map((guide) =>
        guide.id === id ? { ...guide, positionPx: safePos } : guide,
      ),
    }));
  },
  removeGuide(id: string): void {
    setState((prev) => ({
      ...prev,
      guides: prev.guides.filter((guide) => guide.id !== id),
    }));
  },
  clearGuides(): void {
    setState((prev) => ({ ...prev, guides: [] }));
  },
  setLevels(levels: LevelsState, projectId?: string | null): void {
    setState((prev) => {
      if (projectId) {
        return {
          ...prev,
          levelsByProject: { ...prev.levelsByProject, [projectId]: levels },
        };
      }
      const syncedProjectId = retouchSyncContext.projectId;
      return {
        ...prev,
        levels,
        ...(syncedProjectId
          ? { levelsByProject: { ...prev.levelsByProject, [syncedProjectId]: levels } }
          : {}),
      };
    });
    writePersistedPhotoLevelsHslState(state);
  },
  resetLevels(projectId?: string | null): void {
    const next = createDefaultLevelsState();
    setState((prev) => {
      if (projectId) {
        return {
          ...prev,
          levelsByProject: { ...prev.levelsByProject, [projectId]: next },
        };
      }
      const syncedProjectId = retouchSyncContext.projectId;
      return {
        ...prev,
        levels: next,
        ...(syncedProjectId
          ? { levelsByProject: { ...prev.levelsByProject, [syncedProjectId]: next } }
          : {}),
      };
    });
    writePersistedPhotoLevelsHslState(state);
  },
  setHslMixer(hslMixer: HslMixerState, projectId?: string | null): void {
    setState((prev) => {
      if (projectId) {
        return {
          ...prev,
          hslMixerByProject: { ...prev.hslMixerByProject, [projectId]: hslMixer },
        };
      }
      const syncedProjectId = retouchSyncContext.projectId;
      return {
        ...prev,
        hslMixer,
        ...(syncedProjectId
          ? { hslMixerByProject: { ...prev.hslMixerByProject, [syncedProjectId]: hslMixer } }
          : {}),
      };
    });
    writePersistedPhotoLevelsHslState(state);
  },
  resetHslMixer(projectId?: string | null): void {
    const next = createDefaultHslMixerState();
    setState((prev) => {
      if (projectId) {
        return {
          ...prev,
          hslMixerByProject: { ...prev.hslMixerByProject, [projectId]: next },
        };
      }
      const syncedProjectId = retouchSyncContext.projectId;
      return {
        ...prev,
        hslMixer: next,
        ...(syncedProjectId
          ? { hslMixerByProject: { ...prev.hslMixerByProject, [syncedProjectId]: next } }
          : {}),
      };
    });
    writePersistedPhotoLevelsHslState(state);
  },
  resetLevelsAndHsl(projectId?: string | null): void {
    const nextLevels = createDefaultLevelsState();
    const nextHsl = createDefaultHslMixerState();
    setState((prev) => {
      if (projectId) {
        return {
          ...prev,
          levelsByProject: { ...prev.levelsByProject, [projectId]: nextLevels },
          hslMixerByProject: { ...prev.hslMixerByProject, [projectId]: nextHsl },
        };
      }
      const syncedProjectId = retouchSyncContext.projectId;
      return {
        ...prev,
        levels: nextLevels,
        hslMixer: nextHsl,
        ...(syncedProjectId
          ? {
              levelsByProject: { ...prev.levelsByProject, [syncedProjectId]: nextLevels },
              hslMixerByProject: { ...prev.hslMixerByProject, [syncedProjectId]: nextHsl },
            }
          : {}),
      };
    });
    writePersistedPhotoLevelsHslState(state);
  },
  hydrateLevelsHslFromStorage(): void {
    const persisted = readPersistedPhotoLevelsHslState();
    setState((prev) => ({
      ...prev,
      levels: persisted.levels,
      hslMixer: persisted.hslMixer,
      levelsByProject: persisted.levelsByProject,
      hslMixerByProject: persisted.hslMixerByProject,
    }));
  },
  setSmartFilterStack(stack: SmartFilterStack, projectId?: string | null): SmartFilterStack {
    return updateProjectSmartFilterStack(projectId, () => stack);
  },
  addSmartFilter(kind: SmartFilterKind, projectId?: string | null, id?: string): SmartFilterStack {
    return updateProjectSmartFilterStack(projectId, (current) => addSmartFilter(current, kind, id));
  },
  updateSmartFilter(updated: SmartFilterEntry, projectId?: string | null): SmartFilterStack {
    return updateProjectSmartFilterStack(projectId, (current) =>
      updateSmartFilterEntry(current, updated),
    );
  },
  removeSmartFilter(filterId: string, projectId?: string | null): SmartFilterStack {
    return updateProjectSmartFilterStack(projectId, (current) =>
      removeSmartFilter(current, filterId),
    );
  },
  duplicateSmartFilter(
    filterId: string,
    projectId?: string | null,
    newId?: string,
  ): SmartFilterStack {
    return updateProjectSmartFilterStack(projectId, (current) =>
      duplicateSmartFilter(current, filterId, newId),
    );
  },
  reorderSmartFilter(
    fromIndex: number,
    toIndex: number,
    projectId?: string | null,
  ): SmartFilterStack {
    return updateProjectSmartFilterStack(projectId, (current) =>
      reorderSmartFilter(current, fromIndex, toIndex),
    );
  },
  moveSmartFilter(
    filterId: string,
    direction: "up" | "down",
    projectId?: string | null,
  ): SmartFilterStack {
    return updateProjectSmartFilterStack(projectId, (current) =>
      moveSmartFilter(current, filterId, direction),
    );
  },
  toggleSmartFilterEnabled(
    filterId: string,
    enabled?: boolean,
    projectId?: string | null,
  ): SmartFilterStack {
    return updateProjectSmartFilterStack(projectId, (current) =>
      toggleSmartFilterEnabled(current, filterId, enabled),
    );
  },
  setSmartFilterBypass(bypass: boolean, projectId?: string | null): SmartFilterStack {
    return updateProjectSmartFilterStack(projectId, (current) =>
      setSmartFilterStackBypass(current, bypass),
    );
  },
  resetSmartFilter(filterId: string, projectId?: string | null): SmartFilterStack {
    return updateProjectSmartFilterStack(projectId, (current) =>
      resetSmartFilterEntry(current, filterId),
    );
  },
  clearSmartFilters(projectId?: string | null): SmartFilterStack {
    return updateProjectSmartFilterStack(projectId, () => createEmptySmartFilterStack());
  },
  undoSmartFilter(projectId?: string | null): SmartFilterStack | null {
    const bucket = smartFilterHistoryByKey.get(getSmartFilterHistoryKey(projectId));
    if (!bucket || bucket.undo.length === 0) return null;
    const target = bucket.undo.pop();
    if (!target) return null;
    const current = resolveProjectSmartFilters(state, projectId);
    bucket.redo.push(current);
    return updateProjectSmartFilterStack(projectId, () => target, { recordHistory: false });
  },
  redoSmartFilter(projectId?: string | null): SmartFilterStack | null {
    const bucket = smartFilterHistoryByKey.get(getSmartFilterHistoryKey(projectId));
    if (!bucket || bucket.redo.length === 0) return null;
    const target = bucket.redo.pop();
    if (!target) return null;
    const current = resolveProjectSmartFilters(state, projectId);
    bucket.undo.push(current);
    return updateProjectSmartFilterStack(projectId, () => target, { recordHistory: false });
  },
  canUndoSmartFilter(projectId?: string | null): boolean {
    const bucket = smartFilterHistoryByKey.get(getSmartFilterHistoryKey(projectId));
    return Boolean(bucket && bucket.undo.length > 0);
  },
  canRedoSmartFilter(projectId?: string | null): boolean {
    const bucket = smartFilterHistoryByKey.get(getSmartFilterHistoryKey(projectId));
    return Boolean(bucket && bucket.redo.length > 0);
  },
  hydrateSmartFiltersFromStorage(): void {
    const persisted = readPersistedPhotoSmartFiltersState();
    setState((prev) => ({
      ...prev,
      smartFilters: persisted.smartFilters,
      smartFiltersByProject: persisted.smartFiltersByProject,
    }));
  },
  setLutGrading(grading: LutGradingState, projectId?: string | null): LutGradingState {
    return updateProjectLutGrading(projectId, () => grading);
  },
  selectLut(lutId: string | null, projectId?: string | null): LutGradingState {
    return updateProjectLutGrading(projectId, (current) => ({
      selectedLutId: lutId,
      intensity: current.intensity,
      bypassed: false,
    }));
  },
  setLutIntensity(intensity: number, projectId?: string | null): LutGradingState {
    return updateProjectLutGrading(projectId, (current) => ({
      ...current,
      intensity: clampLutIntensity(intensity),
    }));
  },
  setLutBypass(bypassed: boolean, projectId?: string | null): LutGradingState {
    return updateProjectLutGrading(projectId, (current) => ({
      ...current,
      bypassed: Boolean(bypassed),
    }));
  },
  addCustomLut(lut: ParsedLut): ParsedLut {
    setState((prev) => {
      const deduped = prev.customLuts.filter((item) => item.id !== lut.id);
      return {
        ...prev,
        customLuts: [lut, ...deduped],
        lutImportError: null,
      };
    });
    writePersistedPhotoLutState(state);
    return lut;
  },
  importCustomLutText(
    rawText: string,
    fileName: string,
    projectId?: string | null,
  ): LutImportOutcome {
    const current = resolveProjectLutGrading(state, projectId);
    const outcome = applyImportedCubeText(rawText, fileName, current, state.customLuts);
    if (!outcome.ok || !outcome.importedLut) {
      setState((prev) => ({
        ...prev,
        lutImportError: outcome.errorMessage ?? ".cube ファイルの読み込みに失敗しました。",
      }));
      return outcome;
    }

    setState((prev) => {
      if (projectId) {
        return {
          ...prev,
          customLuts: [...outcome.nextCustomLuts],
          lutImportError: null,
          lutGradingByProject: {
            ...prev.lutGradingByProject,
            [projectId]: outcome.nextState,
          },
        };
      }
      const syncedProjectId = retouchSyncContext.projectId;
      return {
        ...prev,
        customLuts: [...outcome.nextCustomLuts],
        lutImportError: null,
        lutGrading: outcome.nextState,
        ...(syncedProjectId
          ? {
              lutGradingByProject: {
                ...prev.lutGradingByProject,
                [syncedProjectId]: outcome.nextState,
              },
            }
          : {}),
      };
    });
    writePersistedPhotoLutState(state);
    return outcome;
  },
  removeCustomLut(lutId: string): void {
    setState((prev) => {
      const nextCustomLuts = prev.customLuts.filter((item) => item.id !== lutId);
      const nextLutGrading =
        prev.lutGrading.selectedLutId === lutId
          ? { ...prev.lutGrading, selectedLutId: null }
          : prev.lutGrading;
      const nextByProject: Record<string, LutGradingState> = {};
      for (const [pid, entry] of Object.entries(prev.lutGradingByProject)) {
        nextByProject[pid] =
          entry.selectedLutId === lutId ? { ...entry, selectedLutId: null } : entry;
      }
      return {
        ...prev,
        customLuts: nextCustomLuts,
        lutGrading: nextLutGrading,
        lutGradingByProject: nextByProject,
      };
    });
    writePersistedPhotoLutState(state);
  },
  clearLutImportError(): void {
    setState((prev) => ({ ...prev, lutImportError: null }));
  },
  resetLutGrading(projectId?: string | null): LutGradingState {
    return updateProjectLutGrading(projectId, () => createDefaultLutGradingState());
  },
  hydrateLutFromStorage(): void {
    const persisted = readPersistedPhotoLutState();
    setState((prev) => ({
      ...prev,
      lutGrading: persisted.lutGrading,
      lutGradingByProject: persisted.lutGradingByProject,
      customLuts: persisted.customLuts,
      lutImportError: null,
    }));
  },
  getCropStraighten(projectId?: string | null): CropStraightenConfig {
    return cloneCropStraightenConfig(resolveProjectCropStraighten(state, projectId));
  },
  setCropStraighten(config: CropStraightenConfig, projectId?: string | null): CropStraightenConfig {
    return updateProjectCropStraighten(projectId, () => cloneCropStraightenConfig(config));
  },
  setCropStraightenBypass(bypassed: boolean, projectId?: string | null): CropStraightenConfig {
    return updateProjectCropStraighten(projectId, (current) => ({
      ...cloneCropStraightenConfig(current),
      enabled: !bypassed,
    }));
  },
  toggleCropStraightenBypass(projectId?: string | null): CropStraightenConfig {
    return updateProjectCropStraighten(projectId, (current) => ({
      ...cloneCropStraightenConfig(current),
      enabled: !current.enabled,
    }));
  },
  resetCropStraighten(projectId?: string | null): CropStraightenConfig {
    return updateProjectCropStraighten(projectId, (current) =>
      resetCropStraightenConfig(current.guideOverlay),
    );
  },
  hydrateCropStraightenFromStorage(): void {
    const persisted = readPersistedPhotoCropStraightenState();
    setState((prev) => ({
      ...prev,
      cropStraighten: persisted.cropStraighten,
      cropStraightenByProject: persisted.cropStraightenByProject,
    }));
  },
  getLensPerspective(projectId?: string | null): LensPerspectiveConfig {
    return cloneLensPerspectiveConfig(resolveProjectLensPerspective(state, projectId));
  },
  setLensPerspective(
    config: LensPerspectiveConfig,
    projectId?: string | null,
  ): LensPerspectiveConfig {
    return updateProjectLensPerspective(projectId, () => cloneLensPerspectiveConfig(config));
  },
  setLensPerspectiveBypass(bypassed: boolean, projectId?: string | null): LensPerspectiveConfig {
    return updateProjectLensPerspective(projectId, (current) => ({
      ...cloneLensPerspectiveConfig(current),
      enabled: !bypassed,
    }));
  },
  toggleLensPerspectiveBypass(projectId?: string | null): LensPerspectiveConfig {
    return updateProjectLensPerspective(projectId, (current) => ({
      ...cloneLensPerspectiveConfig(current),
      enabled: !current.enabled,
    }));
  },
  resetLensPerspective(projectId?: string | null): LensPerspectiveConfig {
    return updateProjectLensPerspective(projectId, () => resetLensPerspectiveConfig());
  },
  hydrateLensPerspectiveFromStorage(): void {
    const persisted = readPersistedPhotoLensPerspectiveState();
    setState((prev) => ({
      ...prev,
      lensPerspective: persisted.lensPerspective,
      lensPerspectiveByProject: persisted.lensPerspectiveByProject,
    }));
  },
  getMagicWand(projectId?: string | null): MagicWandConfig {
    return cloneMagicWandConfig(resolveProjectMagicWand(state, projectId));
  },
  setMagicWand(config: MagicWandConfig, projectId?: string | null): MagicWandConfig {
    return updateProjectMagicWand(projectId, () => cloneMagicWandConfig(config));
  },
  patchMagicWand(patch: Partial<MagicWandConfig>, projectId?: string | null): MagicWandConfig {
    return updateProjectMagicWand(projectId, (current) => ({
      ...cloneMagicWandConfig(current),
      ...patch,
    }));
  },
  applyMagicWandPreset(presetId: MagicWandPresetId, projectId?: string | null): MagicWandConfig {
    return updateProjectMagicWand(projectId, (current) =>
      applyMagicWandPresetToConfig(presetId, current),
    );
  },
  setMagicWandBypass(bypassed: boolean, projectId?: string | null): MagicWandConfig {
    return updateProjectMagicWand(projectId, (current) => ({
      ...cloneMagicWandConfig(current),
      enabled: !bypassed,
    }));
  },
  toggleMagicWandBypass(projectId?: string | null): MagicWandConfig {
    return updateProjectMagicWand(projectId, (current) => ({
      ...cloneMagicWandConfig(current),
      enabled: !current.enabled,
    }));
  },
  resetMagicWand(projectId?: string | null): MagicWandConfig {
    return updateProjectMagicWand(projectId, () => resetMagicWandConfig(), {
      magicWandSeedPickActive: false,
    });
  },
  setMagicWandSeedPickActive(active: boolean): void {
    const nextActive = Boolean(active);
    setState((prev) =>
      prev.magicWandSeedPickActive === nextActive
        ? prev
        : {
            ...prev,
            magicWandSeedPickActive: nextActive,
          },
    );
  },
  setMagicWandPreviewSample(sample: MagicWandPreviewSample | null): void {
    if (areMagicWandPreviewSamplesEqual(state.magicWandPreviewSample, sample)) {
      return;
    }
    setState((prev) => ({
      ...prev,
      magicWandPreviewSample: sample,
    }));
  },
  toggleMagicWandSeedPickActive(): boolean {
    let nextActive = false;
    setState((prev) => {
      nextActive = !prev.magicWandSeedPickActive;
      return {
        ...prev,
        magicWandSeedPickActive: nextActive,
      };
    });
    return nextActive;
  },
  pickMagicWandSeedFromCanvas(
    seedX: number,
    seedY: number,
    options?: {
      targetColorHex?: string;
      projectId?: string | null;
      keepPickMode?: boolean;
    },
  ): MagicWandConfig {
    const safeX = Number.isFinite(seedX) ? Number(Math.max(0, Math.min(1, seedX)).toFixed(3)) : 0;
    const safeY = Number.isFinite(seedY) ? Number(Math.max(0, Math.min(1, seedY)).toFixed(3)) : 0;
    return updateProjectMagicWand(
      options?.projectId,
      (current) => ({
        ...cloneMagicWandConfig(current),
        enabled: true,
        seedX: safeX,
        seedY: safeY,
        ...(options?.targetColorHex ? { targetColorHex: options.targetColorHex } : {}),
      }),
      options?.keepPickMode ? undefined : { magicWandSeedPickActive: false },
    );
  },
  hydrateMagicWandFromStorage(): void {
    const persisted = readPersistedPhotoMagicWandState();
    setState((prev) => ({
      ...prev,
      magicWand: persisted.magicWand,
      magicWandByProject: persisted.magicWandByProject,
    }));
  },
  getColorMatchWipe(projectId?: string | null): ColorMatchWipeState {
    return cloneColorMatchWipeState(resolveProjectColorMatchWipe(state, projectId));
  },
  setColorMatchWipe(
    config: ColorMatchWipeState | ColorMatchWipeConfig,
    projectId?: string | null,
  ): ColorMatchWipeState {
    return updateProjectColorMatchWipe(projectId, (current) =>
      mergeColorMatchPanelConfig(current, config),
    );
  },
  runAutoWhiteBalance(
    rgba: Uint8ClampedArray,
    mode: Exclude<WhiteBalanceMode, "none">,
    options?: {
      whitePointRgb?: readonly [number, number, number];
      projectId?: string | null;
    },
  ): ColorMatchWipeState {
    return updateProjectColorMatchWipe(options?.projectId, (current) => {
      const { nextConfig } = applyAutoWbToConfig(current, rgba, mode, options?.whitePointRgb);
      return {
        ...nextConfig,
        whiteBalanceEnabled: true,
        matchEnabled: current.matchEnabled,
        bypassed: false,
      };
    });
  },
  setWhiteBalanceEnabled(enabled: boolean, projectId?: string | null): ColorMatchWipeState {
    return updateProjectColorMatchWipe(projectId, (current) => ({
      ...current,
      whiteBalanceEnabled: Boolean(enabled) && current.whiteBalanceMode !== "none",
    }));
  },
  setWhiteBalanceStrength(strength: number, projectId?: string | null): ColorMatchWipeState {
    return updateProjectColorMatchWipe(projectId, (current) => ({
      ...current,
      whiteBalanceStrength: clampColorMatchStrength(strength),
    }));
  },
  setReferenceShot(
    reference: ReferenceShotProfile | null,
    projectId?: string | null,
  ): ColorMatchWipeState {
    return updateProjectColorMatchWipe(projectId, (current) => {
      const nextConfig = registerReferenceShotInConfig(current, reference);
      return {
        ...nextConfig,
        whiteBalanceEnabled: current.whiteBalanceEnabled,
        matchEnabled: reference !== null,
        bypassed: reference !== null ? false : current.bypassed,
      };
    });
  },
  setShotMatchEnabled(enabled: boolean, projectId?: string | null): ColorMatchWipeState {
    return updateProjectColorMatchWipe(projectId, (current) => ({
      ...current,
      matchEnabled: Boolean(enabled) && current.referenceShot !== null,
    }));
  },
  setShotMatchStrength(strength: number, projectId?: string | null): ColorMatchWipeState {
    return updateProjectColorMatchWipe(projectId, (current) => ({
      ...current,
      matchStrength: clampColorMatchStrength(strength),
    }));
  },
  updateColorMatchWipeSettings(
    patch: Partial<
      Pick<
        ColorMatchWipeConfig,
        "wipeEnabled" | "wipePositionPct" | "wipeOrientation" | "wipeCompareMode"
      >
    >,
    projectId?: string | null,
  ): ColorMatchWipeState {
    return updateProjectColorMatchWipe(projectId, (current) => {
      const nextConfig = updateWipeSettingsInConfig(current, patch);
      return {
        ...nextConfig,
        whiteBalanceEnabled: current.whiteBalanceEnabled,
        matchEnabled: current.matchEnabled,
        bypassed: current.bypassed,
      };
    });
  },
  setColorMatchWipeBypass(bypassed: boolean, projectId?: string | null): ColorMatchWipeState {
    return updateProjectColorMatchWipe(projectId, (current) => ({
      ...current,
      bypassed: Boolean(bypassed),
    }));
  },
  toggleColorMatchWipeBypass(projectId?: string | null): ColorMatchWipeState {
    return updateProjectColorMatchWipe(projectId, (current) => ({
      ...current,
      bypassed: !current.bypassed,
    }));
  },
  resetColorMatchWipe(projectId?: string | null): ColorMatchWipeState {
    return updateProjectColorMatchWipe(projectId, () => createDefaultColorMatchWipeState());
  },
  hydrateColorMatchWipeFromStorage(): void {
    const persisted = readPersistedPhotoColorMatchWipeState();
    setState((prev) => ({
      ...prev,
      colorMatchWipe: persisted.colorMatchWipe,
      colorMatchWipeByProject: persisted.colorMatchWipeByProject,
    }));
  },
  setTextDraft(patch: Partial<TextLayerSpecDto_Serialize>): void {
    setState((prev) => ({ ...prev, textDraft: { ...prev.textDraft, ...patch } }));
  },
  setShapeDraft(patch: Partial<ShapeLayerSpecDto_Serialize>): void {
    setState((prev) => ({ ...prev, shapeDraft: { ...prev.shapeDraft, ...patch } }));
  },
  setToneCurve(toneCurve: ToneCurveState): void {
    setState((prev) => ({ ...prev, toneCurve }));
    syncToneCurveToBackend(toneCurve);
  },
  resetToneCurve(): void {
    const next = createDefaultToneCurve();
    setState((prev) => ({ ...prev, toneCurve: next }));
    syncToneCurveToBackend(next);
  },
  setLayerTransformOverride(layerId: string, transform: LayerTransformDto): void {
    setState((prev) => ({
      ...prev,
      layerTransforms: { ...prev.layerTransforms, [layerId]: { ...transform } },
    }));
  },
  addLayerEffectOverride(layerId: string, effect: LayerEffectEntryDto): void {
    setState((prev) => {
      const existing = prev.layerEffects[layerId] ?? [];
      const next = existing.some((item) => item.id === effect.id)
        ? existing.map((item) => (item.id === effect.id ? effect : item))
        : [...existing, effect];
      return {
        ...prev,
        layerEffects: { ...prev.layerEffects, [layerId]: next },
      };
    });
  },
  setLayerEffectsList(layerId: string, effects: LayerEffectEntryDto[]): void {
    setState((prev) => ({
      ...prev,
      layerEffects: { ...prev.layerEffects, [layerId]: effects },
    }));
  },
  removeLayerEffectOverride(layerId: string, effectId: string): void {
    setState((prev) => {
      const existing = prev.layerEffects[layerId] ?? [];
      return {
        ...prev,
        layerEffects: {
          ...prev.layerEffects,
          [layerId]: existing.filter((item) => item.id !== effectId),
        },
      };
    });
  },
  setLayerStyle(layerId: string, config: LayerStyleConfig): LayerStyleConfig {
    const cloned = cloneLayerStyleConfig(config);
    setState((prev) => ({
      ...prev,
      layerStyles: {
        ...prev.layerStyles,
        [layerId]: cloned,
      },
    }));
    writePersistedPhotoLayerStylesState(state);
    return cloned;
  },
  applyLayerStylePresetToLayer(layerId: string, presetId: LayerStylePresetId): LayerStyleConfig {
    const next = applyLayerStylePreset(presetId);
    return photoProActions.setLayerStyle(layerId, next);
  },
  toggleLayerStyleMasterForLayer(layerId: string, enabled?: boolean): LayerStyleConfig {
    const current = resolveLayerStyle(state, layerId);
    const next =
      enabled === undefined
        ? toggleLayerStyleMaster(current)
        : { ...cloneLayerStyleConfig(current), enabled };
    return photoProActions.setLayerStyle(layerId, next);
  },
  toggleLayerStyleEffectForLayer(
    layerId: string,
    key: LayerStyleKey,
    enabled?: boolean,
  ): LayerStyleConfig {
    const current = resolveLayerStyle(state, layerId);
    const next = toggleLayerStyleEffect(current, key, enabled);
    return photoProActions.setLayerStyle(layerId, next);
  },
  updateLayerStyleEffectForLayer<K extends LayerStyleKey>(
    layerId: string,
    key: K,
    patch: Partial<LayerStyleConfig[K]>,
  ): LayerStyleConfig {
    const current = resolveLayerStyle(state, layerId);
    const next = updateLayerStyleEffect(current, key, patch);
    return photoProActions.setLayerStyle(layerId, next);
  },
  copyLayerStyle(layerIdOrConfig: string | LayerStyleConfig): LayerStyleConfig {
    const source =
      typeof layerIdOrConfig === "string"
        ? resolveLayerStyle(state, layerIdOrConfig)
        : layerIdOrConfig;
    const cloned = cloneLayerStyleConfig(source);
    setState((prev) => ({
      ...prev,
      copiedLayerStyle: cloned,
    }));
    writePersistedPhotoLayerStylesState(state);
    return cloned;
  },
  pasteLayerStyle(targetLayerId: string): LayerStyleConfig | null {
    if (!state.copiedLayerStyle) return null;
    const cloned = cloneLayerStyleConfig(state.copiedLayerStyle);
    setState((prev) => ({
      ...prev,
      layerStyles: {
        ...prev.layerStyles,
        [targetLayerId]: cloned,
      },
    }));
    writePersistedPhotoLayerStylesState(state);
    return cloned;
  },
  resetLayerStyle(layerId: string): LayerStyleConfig {
    setState((prev) => {
      if (!(layerId in prev.layerStyles)) return prev;
      const nextStyles = { ...prev.layerStyles };
      delete nextStyles[layerId];
      return {
        ...prev,
        layerStyles: nextStyles,
      };
    });
    writePersistedPhotoLayerStylesState(state);
    return createDefaultLayerStyleConfig();
  },
  clearCopiedLayerStyle(): void {
    setState((prev) => ({
      ...prev,
      copiedLayerStyle: null,
    }));
    writePersistedPhotoLayerStylesState(state);
  },
  hydrateLayerStylesFromStorage(): void {
    const persisted = readPersistedPhotoLayerStylesState();
    setState((prev) => ({
      ...prev,
      layerStyles: persisted.layerStyles,
      copiedLayerStyle: persisted.copiedLayerStyle,
    }));
  },
  getLayerLiquify(layerId: string, projectId?: string | null): LiquifyConfig {
    return cloneLiquifyConfig(resolveLayerLiquify(state, layerId, projectId));
  },
  setLayerLiquify(
    layerId: string,
    config: LiquifyConfig,
    projectId?: string | null,
  ): LiquifyConfig {
    return updateLayerLiquifyConfig(layerId, projectId, () => cloneLiquifyConfig(config));
  },
  appendLayerLiquifyStroke(
    layerId: string,
    stroke: Omit<LiquifyStroke, "id"> & { id?: string },
    projectId?: string | null,
  ): LiquifyConfig {
    return updateLayerLiquifyConfig(layerId, projectId, (current) =>
      appendLiquifyStrokeToConfig(current, stroke),
    );
  },
  undoLayerLiquifyStroke(layerId: string, projectId?: string | null): LiquifyConfig {
    return updateLayerLiquifyConfig(layerId, projectId, (current) =>
      undoLastLiquifyStrokeInConfig(current),
    );
  },
  applyLayerLiquifyPreset(
    layerId: string,
    presetId: LiquifyPresetId,
    projectId?: string | null,
  ): LiquifyConfig {
    return updateLayerLiquifyConfig(layerId, projectId, (current) =>
      applyLiquifyPresetToConfig(presetId, current),
    );
  },
  toggleLayerLiquifyBypass(layerId: string, projectId?: string | null): LiquifyConfig {
    return updateLayerLiquifyConfig(layerId, projectId, (current) => toggleLiquifyEnabled(current));
  },
  resetLayerLiquify(layerId: string, projectId?: string | null): LiquifyConfig {
    setState((prev) => {
      if (projectId) {
        const projectMap = prev.layerLiquifyByProject[projectId];
        if (!projectMap || !(layerId in projectMap)) return prev;
        const nextProjectMap = { ...projectMap };
        delete nextProjectMap[layerId];
        return {
          ...prev,
          layerLiquifyByProject: {
            ...prev.layerLiquifyByProject,
            [projectId]: nextProjectMap,
          },
        };
      }
      const nextUnscoped = { ...prev.layerLiquify };
      delete nextUnscoped[layerId];
      const syncedProjectId = retouchSyncContext.projectId;
      let nextByProject = prev.layerLiquifyByProject;
      if (syncedProjectId && prev.layerLiquifyByProject[syncedProjectId]?.[layerId]) {
        const nextProjectMap = { ...prev.layerLiquifyByProject[syncedProjectId] };
        delete nextProjectMap[layerId];
        nextByProject = {
          ...prev.layerLiquifyByProject,
          [syncedProjectId]: nextProjectMap,
        };
      }
      return {
        ...prev,
        layerLiquify: nextUnscoped,
        layerLiquifyByProject: nextByProject,
      };
    });
    writePersistedPhotoLiquifyState(state);
    return resetLiquifyConfig();
  },
  hydrateLiquifyFromStorage(): void {
    const persisted = readPersistedPhotoLiquifyState();
    setState((prev) => ({
      ...prev,
      layerLiquify: persisted.layerLiquify,
      layerLiquifyByProject: persisted.layerLiquifyByProject,
    }));
  },
  getLayerPerspectiveWarp(layerId: string, projectId?: string | null): PerspectiveWarpConfig {
    return clonePerspectiveWarpConfig(resolveLayerPerspectiveWarp(state, layerId, projectId));
  },
  setLayerPerspectiveWarp(
    layerId: string,
    config: PerspectiveWarpConfig,
    projectId?: string | null,
  ): PerspectiveWarpConfig {
    return updateLayerPerspectiveWarpConfig(layerId, projectId, () =>
      clonePerspectiveWarpConfig(config),
    );
  },
  setLayerPerspectiveCorner(
    layerId: string,
    cornerIndex: PerspectiveCornerIndex,
    point: Partial<PerspectivePoint2D>,
    projectId?: string | null,
  ): PerspectiveWarpConfig {
    return updateLayerPerspectiveWarpConfig(layerId, projectId, (current) =>
      updatePerspectiveWarpCornerInConfig(current, cornerIndex, point),
    );
  },
  setLayerPerspectiveKeystone(
    layerId: string,
    patch: { verticalKeystone?: number; horizontalKeystone?: number },
    projectId?: string | null,
  ): PerspectiveWarpConfig {
    return updateLayerPerspectiveWarpConfig(layerId, projectId, (current) =>
      updatePerspectiveWarpKeystoneInConfig(current, patch),
    );
  },
  applyLayerPerspectiveWarpPreset(
    layerId: string,
    presetId: PerspectiveWarpPresetId,
    projectId?: string | null,
  ): PerspectiveWarpConfig {
    return updateLayerPerspectiveWarpConfig(layerId, projectId, (current) =>
      applyPerspectiveWarpPresetToConfig(presetId, current),
    );
  },
  toggleLayerPerspectiveWarpBypass(
    layerId: string,
    projectId?: string | null,
  ): PerspectiveWarpConfig {
    return updateLayerPerspectiveWarpConfig(layerId, projectId, (current) =>
      togglePerspectiveWarpBypassInConfig(current),
    );
  },
  toggleLayerPerspectiveWarpEnabled(
    layerId: string,
    projectId?: string | null,
  ): PerspectiveWarpConfig {
    return updateLayerPerspectiveWarpConfig(layerId, projectId, (current) =>
      togglePerspectiveWarpEnabledInConfig(current),
    );
  },
  resetLayerPerspectiveWarp(layerId: string, projectId?: string | null): PerspectiveWarpConfig {
    const currentGrid = resolveLayerPerspectiveWarp(state, layerId, projectId).showGridOverlay;
    setState((prev) => {
      if (projectId) {
        const projectMap = prev.layerPerspectiveWarpByProject[projectId];
        if (!projectMap || !(layerId in projectMap)) return prev;
        const nextProjectMap = { ...projectMap };
        delete nextProjectMap[layerId];
        return {
          ...prev,
          layerPerspectiveWarpByProject: {
            ...prev.layerPerspectiveWarpByProject,
            [projectId]: nextProjectMap,
          },
        };
      }
      const nextUnscoped = { ...prev.layerPerspectiveWarp };
      delete nextUnscoped[layerId];
      const syncedProjectId = retouchSyncContext.projectId;
      let nextByProject = prev.layerPerspectiveWarpByProject;
      if (syncedProjectId && prev.layerPerspectiveWarpByProject[syncedProjectId]?.[layerId]) {
        const nextProjectMap = { ...prev.layerPerspectiveWarpByProject[syncedProjectId] };
        delete nextProjectMap[layerId];
        nextByProject = {
          ...prev.layerPerspectiveWarpByProject,
          [syncedProjectId]: nextProjectMap,
        };
      }
      return {
        ...prev,
        layerPerspectiveWarp: nextUnscoped,
        layerPerspectiveWarpByProject: nextByProject,
      };
    });
    writePersistedPhotoPerspectiveWarpState(state);
    return resetPerspectiveWarpConfig(currentGrid);
  },
  setPerspectiveWarpEditActive(active: boolean): void {
    setState((prev) => ({
      ...prev,
      perspectiveWarpEditActive: Boolean(active),
      ...(active ? { magicWandSeedPickActive: false, penCutoutEditActive: false } : {}),
    }));
  },
  togglePerspectiveWarpEditActive(): boolean {
    const next = !state.perspectiveWarpEditActive;
    setState((prev) => ({
      ...prev,
      perspectiveWarpEditActive: next,
      ...(next ? { magicWandSeedPickActive: false, penCutoutEditActive: false } : {}),
    }));
    return next;
  },
  hydratePerspectiveWarpFromStorage(): void {
    const persisted = readPersistedPhotoPerspectiveWarpState();
    setState((prev) => ({
      ...prev,
      layerPerspectiveWarp: persisted.layerPerspectiveWarp,
      layerPerspectiveWarpByProject: persisted.layerPerspectiveWarpByProject,
    }));
  },
  getLayerPenCutout(layerId: string, projectId?: string | null): PenCutoutConfig {
    return clonePenCutoutConfig(resolveLayerPenCutout(state, layerId, projectId));
  },
  setLayerPenCutout(
    layerId: string,
    config: PenCutoutConfig,
    projectId?: string | null,
  ): PenCutoutConfig {
    return updateLayerPenCutoutConfig(layerId, projectId, () => clonePenCutoutConfig(config));
  },
  addLayerPenCutoutPoint(
    layerId: string,
    point: { x: number; y: number; id?: string },
    projectId?: string | null,
  ): PenCutoutConfig {
    return updateLayerPenCutoutConfig(layerId, projectId, (current) =>
      addPenCutoutPointToConfig(current, point),
    );
  },
  insertLayerPenCutoutPoint(
    layerId: string,
    point: { x: number; y: number; id?: string },
    projectId?: string | null,
  ): PenCutoutConfig {
    return updateLayerPenCutoutConfig(layerId, projectId, (current) =>
      insertPenCutoutPointInConfig(current, point),
    );
  },
  updateLayerPenCutoutPoint(
    layerId: string,
    pointId: string,
    patch: Partial<Pick<PenCutoutPoint, "x" | "y">>,
    projectId?: string | null,
  ): PenCutoutConfig {
    return updateLayerPenCutoutConfig(layerId, projectId, (current) =>
      updatePenCutoutPointInConfig(current, pointId, patch),
    );
  },
  removeLayerPenCutoutPoint(
    layerId: string,
    pointId: string,
    projectId?: string | null,
  ): PenCutoutConfig {
    return updateLayerPenCutoutConfig(layerId, projectId, (current) =>
      removePenCutoutPointInConfig(current, pointId),
    );
  },
  removeLastLayerPenCutoutPoint(layerId: string, projectId?: string | null): PenCutoutConfig {
    return updateLayerPenCutoutConfig(layerId, projectId, (current) =>
      removeLastPenCutoutPointInConfig(current),
    );
  },
  closeLayerPenCutout(layerId: string, projectId?: string | null): PenCutoutConfig {
    return updateLayerPenCutoutConfig(layerId, projectId, (current) =>
      closePenCutoutPathInConfig(current),
    );
  },
  reopenLayerPenCutout(layerId: string, projectId?: string | null): PenCutoutConfig {
    return updateLayerPenCutoutConfig(layerId, projectId, (current) =>
      reopenPenCutoutPathInConfig(current),
    );
  },
  applyLayerPenCutoutPreset(
    layerId: string,
    presetId: PenCutoutPresetId,
    projectId?: string | null,
  ): PenCutoutConfig {
    return updateLayerPenCutoutConfig(layerId, projectId, (current) =>
      applyPenCutoutPresetToConfig(presetId, current),
    );
  },
  toggleLayerPenCutoutBypass(layerId: string, projectId?: string | null): PenCutoutConfig {
    return updateLayerPenCutoutConfig(layerId, projectId, (current) =>
      togglePenCutoutBypassInConfig(current),
    );
  },
  toggleLayerPenCutoutEnabled(layerId: string, projectId?: string | null): PenCutoutConfig {
    return updateLayerPenCutoutConfig(layerId, projectId, (current) =>
      togglePenCutoutEnabledInConfig(current),
    );
  },
  resetLayerPenCutout(layerId: string, projectId?: string | null): PenCutoutConfig {
    const currentOverlay = resolveLayerPenCutout(state, layerId, projectId).showPathOverlay;
    setState((prev) => {
      if (projectId) {
        const projectMap = prev.layerPenCutoutByProject[projectId];
        if (!projectMap || !(layerId in projectMap)) return prev;
        const nextProjectMap = { ...projectMap };
        delete nextProjectMap[layerId];
        return {
          ...prev,
          layerPenCutoutByProject: {
            ...prev.layerPenCutoutByProject,
            [projectId]: nextProjectMap,
          },
        };
      }
      const nextUnscoped = { ...prev.layerPenCutout };
      delete nextUnscoped[layerId];
      const syncedProjectId = retouchSyncContext.projectId;
      let nextByProject = prev.layerPenCutoutByProject;
      if (syncedProjectId && prev.layerPenCutoutByProject[syncedProjectId]?.[layerId]) {
        const nextProjectMap = { ...prev.layerPenCutoutByProject[syncedProjectId] };
        delete nextProjectMap[layerId];
        nextByProject = {
          ...prev.layerPenCutoutByProject,
          [syncedProjectId]: nextProjectMap,
        };
      }
      return {
        ...prev,
        layerPenCutout: nextUnscoped,
        layerPenCutoutByProject: nextByProject,
      };
    });
    writePersistedPhotoPenCutoutState(state);
    return resetPenCutoutConfig(currentOverlay);
  },
  setPenCutoutEditActive(active: boolean): void {
    setState((prev) => ({
      ...prev,
      penCutoutEditActive: Boolean(active),
      ...(active ? { magicWandSeedPickActive: false, perspectiveWarpEditActive: false } : {}),
    }));
  },
  togglePenCutoutEditActive(): boolean {
    const next = !state.penCutoutEditActive;
    setState((prev) => ({
      ...prev,
      penCutoutEditActive: next,
      ...(next ? { magicWandSeedPickActive: false, perspectiveWarpEditActive: false } : {}),
    }));
    return next;
  },
  hydratePenCutoutFromStorage(): void {
    const persisted = readPersistedPhotoPenCutoutState();
    setState((prev) => ({
      ...prev,
      layerPenCutout: persisted.layerPenCutout,
      layerPenCutoutByProject: persisted.layerPenCutoutByProject,
    }));
  },
  getLayerGroundReflection(layerId: string, projectId?: string | null): GroundReflectionConfig {
    return cloneGroundReflectionConfig(resolveLayerGroundReflection(state, layerId, projectId));
  },
  setLayerGroundReflection(
    layerId: string,
    config: GroundReflectionConfig,
    projectId?: string | null,
  ): GroundReflectionConfig {
    return updateLayerGroundReflectionConfig(layerId, projectId, () =>
      cloneGroundReflectionConfig(config),
    );
  },
  applyLayerGroundReflectionPreset(
    layerId: string,
    presetId: GroundReflectionPresetId,
    projectId?: string | null,
  ): GroundReflectionConfig {
    return updateLayerGroundReflectionConfig(layerId, projectId, () =>
      applyGroundReflectionPresetToConfig(presetId),
    );
  },
  toggleLayerGroundReflectionBypass(
    layerId: string,
    projectId?: string | null,
  ): GroundReflectionConfig {
    return updateLayerGroundReflectionConfig(layerId, projectId, (current) =>
      toggleGroundReflectionBypassInConfig(current),
    );
  },
  toggleLayerGroundReflectionEnabled(
    layerId: string,
    projectId?: string | null,
  ): GroundReflectionConfig {
    return updateLayerGroundReflectionConfig(layerId, projectId, (current) =>
      toggleGroundReflectionEnabledInConfig(current),
    );
  },
  resetLayerGroundReflection(layerId: string, projectId?: string | null): GroundReflectionConfig {
    setState((prev) => {
      if (projectId) {
        const projectMap = prev.layerGroundReflectionByProject[projectId];
        if (!projectMap || !(layerId in projectMap)) return prev;
        const nextProjectMap = { ...projectMap };
        delete nextProjectMap[layerId];
        return {
          ...prev,
          layerGroundReflectionByProject: {
            ...prev.layerGroundReflectionByProject,
            [projectId]: nextProjectMap,
          },
        };
      }
      const nextUnscoped = { ...prev.layerGroundReflection };
      delete nextUnscoped[layerId];
      const syncedProjectId = retouchSyncContext.projectId;
      let nextByProject = prev.layerGroundReflectionByProject;
      if (syncedProjectId && prev.layerGroundReflectionByProject[syncedProjectId]?.[layerId]) {
        const nextProjectMap = { ...prev.layerGroundReflectionByProject[syncedProjectId] };
        delete nextProjectMap[layerId];
        nextByProject = {
          ...prev.layerGroundReflectionByProject,
          [syncedProjectId]: nextProjectMap,
        };
      }
      return {
        ...prev,
        layerGroundReflection: nextUnscoped,
        layerGroundReflectionByProject: nextByProject,
      };
    });
    writePersistedPhotoGroundReflectionState(state);
    return resetGroundReflectionConfig();
  },
  hydrateGroundReflectionFromStorage(): void {
    const persisted = readPersistedPhotoGroundReflectionState();
    setState((prev) => ({
      ...prev,
      layerGroundReflection: persisted.layerGroundReflection,
      layerGroundReflectionByProject: persisted.layerGroundReflectionByProject,
    }));
  },
  getLayerBlendIf(layerId: string, projectId?: string | null): BlendIfConfig {
    return cloneBlendIfConfig(resolveLayerBlendIf(state, layerId, projectId));
  },
  setLayerBlendIf(
    layerId: string,
    config: BlendIfConfig,
    projectId?: string | null,
  ): BlendIfConfig {
    return updateLayerBlendIfConfig(layerId, projectId, () => cloneBlendIfConfig(config));
  },
  applyLayerBlendIfPreset(
    layerId: string,
    presetId: BlendIfPresetId,
    projectId?: string | null,
  ): BlendIfConfig {
    return updateLayerBlendIfConfig(layerId, projectId, () => applyBlendIfPresetToConfig(presetId));
  },
  toggleLayerBlendIfEnabled(layerId: string, projectId?: string | null): BlendIfConfig {
    return updateLayerBlendIfConfig(layerId, projectId, (current) => toggleBlendIfEnabled(current));
  },
  resetLayerBlendIf(layerId: string, projectId?: string | null): BlendIfConfig {
    setState((prev) => {
      if (projectId) {
        const projectMap = prev.layerBlendIfByProject[projectId];
        if (!projectMap || !(layerId in projectMap)) return prev;
        const nextProjectMap = { ...projectMap };
        delete nextProjectMap[layerId];
        return {
          ...prev,
          layerBlendIfByProject: {
            ...prev.layerBlendIfByProject,
            [projectId]: nextProjectMap,
          },
        };
      }
      const nextUnscoped = { ...prev.layerBlendIf };
      delete nextUnscoped[layerId];
      const syncedProjectId = retouchSyncContext.projectId;
      let nextByProject = prev.layerBlendIfByProject;
      if (syncedProjectId && prev.layerBlendIfByProject[syncedProjectId]?.[layerId]) {
        const nextProjectMap = { ...prev.layerBlendIfByProject[syncedProjectId] };
        delete nextProjectMap[layerId];
        nextByProject = {
          ...prev.layerBlendIfByProject,
          [syncedProjectId]: nextProjectMap,
        };
      }
      return {
        ...prev,
        layerBlendIf: nextUnscoped,
        layerBlendIfByProject: nextByProject,
      };
    });
    writePersistedPhotoBlendIfState(state);
    return resetBlendIfConfig();
  },
  hydrateBlendIfFromStorage(): void {
    const persisted = readPersistedPhotoBlendIfState();
    setState((prev) => ({
      ...prev,
      layerBlendIf: persisted.layerBlendIf,
      layerBlendIfByProject: persisted.layerBlendIfByProject,
    }));
  },
  attachLayerMeta(layerId: string, attachment: PendingLayerAttachment): void {
    setState((prev) => ({
      ...prev,
      layerTextSpecs: attachment.textSpec
        ? { ...prev.layerTextSpecs, [layerId]: attachment.textSpec }
        : prev.layerTextSpecs,
      layerShapeSpecs: attachment.shapeSpec
        ? { ...prev.layerShapeSpecs, [layerId]: attachment.shapeSpec }
        : prev.layerShapeSpecs,
      layerTransforms: attachment.transform
        ? { ...prev.layerTransforms, [layerId]: attachment.transform }
        : prev.layerTransforms,
      layerEffects: attachment.effects
        ? { ...prev.layerEffects, [layerId]: attachment.effects }
        : prev.layerEffects,
      pendingAttachment: null,
    }));
  },
  queuePendingAttachment(attachment: PendingLayerAttachment | null): void {
    setState((prev) => ({ ...prev, pendingAttachment: attachment }));
  },
  markLayerRemoved(layerId: string): void {
    setState((prev) => ({
      ...prev,
      removedLayerIds: { ...prev.removedLayerIds, [layerId]: true },
    }));
  },
  clearLayerSpecOverrides(layerId?: string): void {
    setState((prev) => {
      if (!layerId) {
        if (
          Object.keys(prev.layerTextSpecs).length === 0 &&
          Object.keys(prev.layerShapeSpecs).length === 0
        ) {
          return prev;
        }
        return {
          ...prev,
          layerTextSpecs: {},
          layerShapeSpecs: {},
        };
      }
      if (!(layerId in prev.layerTextSpecs) && !(layerId in prev.layerShapeSpecs)) {
        return prev;
      }
      const nextTextSpecs = { ...prev.layerTextSpecs };
      const nextShapeSpecs = { ...prev.layerShapeSpecs };
      delete nextTextSpecs[layerId];
      delete nextShapeSpecs[layerId];
      return {
        ...prev,
        layerTextSpecs: nextTextSpecs,
        layerShapeSpecs: nextShapeSpecs,
      };
    });
  },
  applyTauriSnapshot(snapshot: ProjectSnapshotDto_Serialize): void {
    setState((prev) => {
      const nextTextSpecs = { ...prev.layerTextSpecs };
      const nextShapeSpecs = { ...prev.layerShapeSpecs };
      for (const layer of snapshot.layers) {
        if (layer.textSpec && layer.id in nextTextSpecs) {
          delete nextTextSpecs[layer.id];
        }
        if (layer.shapeSpec && layer.id in nextShapeSpecs) {
          delete nextShapeSpecs[layer.id];
        }
      }
      return {
        ...prev,
        layerTextSpecs: nextTextSpecs,
        layerShapeSpecs: nextShapeSpecs,
        tauriSnapshotOverride: snapshot,
      };
    });
  },
  setPreviewDiagnostic(previewDiagnostic: PhotoErrorDiagnostic | null): void {
    setState((prev) => ({
      ...prev,
      previewDiagnostic,
    }));
  },
  setHistogramDiagnostic(histogramDiagnostic: PhotoErrorDiagnostic | null): void {
    setState((prev) => ({
      ...prev,
      histogramDiagnostic,
    }));
  },
  setEyedropperDiagnostic(eyedropperDiagnostic: PhotoErrorDiagnostic | null): void {
    setState((prev) => ({
      ...prev,
      eyedropperDiagnostic,
    }));
  },
  setExportDiagnostic(exportDiagnostic: PhotoErrorDiagnostic | null): void {
    setState((prev) => ({
      ...prev,
      exportDiagnostic,
    }));
  },
  clearPhotoDiagnostics(): void {
    setState((prev) => ({
      ...prev,
      previewDiagnostic: null,
      histogramDiagnostic: null,
      eyedropperDiagnostic: null,
      exportDiagnostic: null,
    }));
  },
  requestPreviewReload(): number {
    let nextNonce = state.previewReloadNonce + 1;
    setState((prev) => {
      nextNonce = prev.previewReloadNonce + 1;
      return {
        ...prev,
        previewDiagnostic: null,
        histogramDiagnostic: null,
        eyedropperDiagnostic: null,
        previewReloadNonce: nextNonce,
      };
    });
    return nextNonce;
  },
  setProjectCanvasExtensionFill(projectId: string, config: CanvasExtensionFillConfig | null): void {
    if (!projectId) return;
    setState((prev) => {
      const next = { ...prev.canvasExtensionFillByProject };
      if (config) {
        next[projectId] = { ...config };
      } else {
        delete next[projectId];
      }
      return {
        ...prev,
        canvasExtensionFillByProject: next,
      };
    });
  },
  resetPhotoProState(options?: { clearStorage?: boolean }): void {
    if (options?.clearStorage !== false) {
      clearPersistedPhotoLutState();
      clearPersistedPhotoLayerStylesState();
      clearPersistedPhotoCropStraightenState();
      clearPersistedPhotoLensPerspectiveState();
      clearPersistedPhotoMagicWandState();
      clearPersistedPhotoColorMatchWipeState();
      clearPersistedPhotoLevelsHslState();
      clearPersistedPhotoLiquifyState();
      clearPersistedPhotoPerspectiveWarpState();
      clearPersistedPhotoPenCutoutState();
      clearPersistedPhotoGroundReflectionState();
      clearPersistedPhotoBlendIfState();
      clearPersistedPhotoSmartFiltersState();
    }
    smartFilterHistoryByKey.clear();
    retouchSyncContext = { ...DEFAULT_RETOUCH_SYNC_CONTEXT };
    retouchIpcBridge = null;
    state = createInitialState(false);
    emit();
  },
};
