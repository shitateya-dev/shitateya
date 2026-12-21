import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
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
  createDefaultHslMixerState,
  createDefaultLevelsState,
  type HslMixerState,
  type LevelsState,
} from "../inspector/PhotoLevelsHslPanel";
import { createDefaultToneCurve, type ToneCurveState } from "../inspector/toneCurveMath";
import {
  type BrushStrokeRecord,
  clampBrushSettings,
  clampFeatherPx,
  type SampledPixelColor,
  type SelectionRegion,
  type SelectionShape,
} from "./selectionGeometry";

export type ExtendedPhotoToolId =
  PhotoToolId | "brush" | "mask" | "marquee" | "shape" | "healing" | "clone";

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

export interface PhotoProState {
  extendedTool: Exclude<ExtendedPhotoToolId, PhotoToolId> | null;
  marqueeShape: SelectionShape;
  marqueeFeatherPx: number;
  selection: SelectionRegion | null;
  sampledColor: SampledPixelColor | null;
  foregroundHex: string;
  backgroundHex: string;
  brushRadiusPx: number;
  brushOpacity: number;
  brushHardness: number;
  maskMode: "mask_hide" | "mask_reveal";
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
  layerTransforms: Record<string, LayerTransformDto>;
  layerEffects: Record<string, LayerEffectEntryDto[]>;
  layerTextSpecs: Record<string, TextLayerSpecDto_Serialize>;
  layerShapeSpecs: Record<string, ShapeLayerSpecDto_Serialize>;
  removedLayerIds: Record<string, true>;
  tauriSnapshotOverride: ProjectSnapshotDto_Serialize | null;
  pendingAttachment: PendingLayerAttachment | null;
}

function createInitialState(): PhotoProState {
  return {
    extendedTool: null,
    marqueeShape: "rect",
    marqueeFeatherPx: 0,
    selection: null,
    sampledColor: null,
    foregroundHex: "#e6e8ec",
    backgroundHex: "#141518",
    brushRadiusPx: 24,
    brushOpacity: 0.85,
    brushHardness: 0.65,
    maskMode: "mask_hide",
    strokes: [],
    healingPatches: [],
    cloneStrokes: [],
    cloneSource: null,
    guides: [],
    textDraft: { ...DEFAULT_TEXT_SPEC },
    shapeDraft: { ...DEFAULT_SHAPE_SPEC },
    toneCurve: createDefaultToneCurve(),
    levels: createDefaultLevelsState(),
    hslMixer: createDefaultHslMixerState(),
    levelsByProject: {},
    hslMixerByProject: {},
    layerTransforms: {},
    layerEffects: {},
    layerTextSpecs: {},
    layerShapeSpecs: {},
    removedLayerIds: {},
    tauriSnapshotOverride: null,
    pendingAttachment: null,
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
  state = updater(state);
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
    tool === "shape" ||
    tool === "healing" ||
    tool === "clone"
  );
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

export function resolveEffectiveProject(
  project: ProjectSnapshotDto_Serialize | null,
  proState: PhotoProState,
): ProjectSnapshotDto_Serialize | null {
  if (!project) return proState.tauriSnapshotOverride;

  const baseProject =
    proState.tauriSnapshotOverride &&
    proState.tauriSnapshotOverride.id === project.id &&
    proState.tauriSnapshotOverride.revision >= project.revision
      ? proState.tauriSnapshotOverride
      : project;

  const effectiveLayers = baseProject.layers
    .filter((layer) => !proState.removedLayerIds[layer.id])
    .map((layer) => {
      const transform = proState.layerTransforms[layer.id] ?? layer.transform;
      const effects = proState.layerEffects[layer.id] ?? layer.effects;
      const textSpec = proState.layerTextSpecs[layer.id] ?? layer.textSpec;
      const shapeSpec = proState.layerShapeSpecs[layer.id] ?? layer.shapeSpec;
      return {
        ...layer,
        ...(transform ? { transform } : {}),
        ...(effects ? { effects } : {}),
        ...(textSpec ? { textSpec } : {}),
        ...(shapeSpec ? { shapeSpec } : {}),
      };
    });

  return {
    ...baseProject,
    layers: effectiveLayers,
  };
}

export const photoProActions = {
  setRetouchSyncContext(context: PhotoRetouchSyncContext): void {
    retouchSyncContext = { ...context };
  },
  setRetouchIpcBridge(bridge: PhotoRetouchIpcBridge | null): void {
    retouchIpcBridge = bridge;
  },
  setExtendedTool(tool: Exclude<ExtendedPhotoToolId, PhotoToolId> | null): void {
    setState((prev) => ({ ...prev, extendedTool: tool }));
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
    setState((prev) => ({ ...prev, selection }));
    syncSelectionToBackend(selection);
  },
  clearSelection(): void {
    setState((prev) => ({ ...prev, selection: null }));
    syncSelectionToBackend(null);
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
  applyTauriSnapshot(snapshot: ProjectSnapshotDto_Serialize): void {
    setState((prev) => ({
      ...prev,
      tauriSnapshotOverride: snapshot,
    }));
  },
  resetPhotoProState(): void {
    retouchSyncContext = { ...DEFAULT_RETOUCH_SYNC_CONTEXT };
    retouchIpcBridge = null;
    state = createInitialState();
    emit();
  },
};
