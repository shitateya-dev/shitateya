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
import { createDefaultToneCurve, type ToneCurveState } from "../inspector/toneCurveMath";
import {
  type BrushStrokeRecord,
  clampBrushSettings,
  clampFeatherPx,
  type SampledPixelColor,
  type SelectionRegion,
  type SelectionShape,
} from "./selectionGeometry";

export type ExtendedPhotoToolId = PhotoToolId | "brush" | "mask" | "marquee" | "shape";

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
  textDraft: TextLayerSpecDto_Serialize;
  shapeDraft: ShapeLayerSpecDto_Serialize;
  toneCurve: ToneCurveState;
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
    textDraft: { ...DEFAULT_TEXT_SPEC },
    shapeDraft: { ...DEFAULT_SHAPE_SPEC },
    toneCurve: createDefaultToneCurve(),
    layerTransforms: {},
    layerEffects: {},
    layerTextSpecs: {},
    layerShapeSpecs: {},
    removedLayerIds: {},
    tauriSnapshotOverride: null,
    pendingAttachment: null,
  };
}

let state: PhotoProState = createInitialState();
const listeners = new Set<() => void>();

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
  return tool === "brush" || tool === "mask" || tool === "marquee" || tool === "shape";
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
  setExtendedTool(tool: Exclude<ExtendedPhotoToolId, PhotoToolId> | null): void {
    setState((prev) => ({ ...prev, extendedTool: tool }));
  },
  setMarqueeShape(shape: SelectionShape): void {
    setState((prev) => ({
      ...prev,
      marqueeShape: shape,
      selection: prev.selection ? { ...prev.selection, shape } : null,
    }));
  },
  setMarqueeFeatherPx(featherPx: number): void {
    const clamped = clampFeatherPx(featherPx);
    setState((prev) => ({
      ...prev,
      marqueeFeatherPx: clamped,
      selection: prev.selection ? { ...prev.selection, featherPx: clamped } : null,
    }));
  },
  setSelection(selection: SelectionRegion | null): void {
    setState((prev) => ({ ...prev, selection }));
  },
  clearSelection(): void {
    setState((prev) => ({ ...prev, selection: null }));
  },
  setSampledColor(sampledColor: SampledPixelColor | null): void {
    setState((prev) => ({ ...prev, sampledColor }));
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
  },
  undoBrushStroke(): void {
    setState((prev) => ({ ...prev, strokes: prev.strokes.slice(0, -1) }));
  },
  clearBrushStrokes(): void {
    setState((prev) => ({ ...prev, strokes: [] }));
  },
  setTextDraft(patch: Partial<TextLayerSpecDto_Serialize>): void {
    setState((prev) => ({ ...prev, textDraft: { ...prev.textDraft, ...patch } }));
  },
  setShapeDraft(patch: Partial<ShapeLayerSpecDto_Serialize>): void {
    setState((prev) => ({ ...prev, shapeDraft: { ...prev.shapeDraft, ...patch } }));
  },
  setToneCurve(toneCurve: ToneCurveState): void {
    setState((prev) => ({ ...prev, toneCurve }));
  },
  resetToneCurve(): void {
    setState((prev) => ({ ...prev, toneCurve: createDefaultToneCurve() }));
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
    state = createInitialState();
    emit();
  },
};
