import type { StudioStateController } from "../../app/useStudioState";
import {
  commands,
  type LayerDto_Serialize,
  type LayerEffectEntryDto,
  type LayerTransformDto,
  type PhotoHistogramDto,
  type ShapeLayerSpecDto_Serialize,
  type TextLayerSpecDto_Serialize,
} from "../../generated/bindings";
import {
  getPhotoProState,
  photoProActions,
  resolveEffectiveLayerEffects,
  resolveEffectiveLayerTransform,
} from "./photoProStore";

export async function executeAddTextLayer(
  studio: StudioStateController,
  name: string,
  spec: TextLayerSpecDto_Serialize,
  options?: {
    offsetX?: number;
    offsetY?: number;
    onAddTextLayer?: (name: string, spec: TextLayerSpecDto_Serialize) => void | Promise<void>;
  },
): Promise<void> {
  const project = studio.project;
  if (!project) return;
  const safeName = name.trim() || spec.text.trim() || "テキストレイヤー";

  if (options?.onAddTextLayer) {
    await options.onAddTextLayer(safeName, spec);
    return;
  }

  if (studio.clientMode === "tauri") {
    try {
      const updated = await commands.addTextLayer({
        projectId: project.id,
        name: safeName,
        spec,
      });
      photoProActions.applyTauriSnapshot(updated);
      const newest = updated.layers[updated.layers.length - 1];
      if (newest) {
        studio.setSelectedLayerId(newest.id);
        if (options?.offsetX || options?.offsetY) {
          await executeSetLayerTransform(studio, newest, {
            offsetX: options.offsetX ?? 0,
            offsetY: options.offsetY ?? 0,
            scaleX: 1,
            scaleY: 1,
            rotationDeg: 0,
            flipX: false,
            flipY: false,
          });
        }
      }
      return;
    } catch {
      // Fall back to standard studio layer creation if Tauri command fails
    }
  }

  photoProActions.queuePendingAttachment({
    baselineLayerIds: project.layers.map((l) => l.id),
    textSpec: { ...spec },
    ...(options?.offsetX || options?.offsetY
      ? {
          transform: {
            offsetX: options.offsetX ?? 0,
            offsetY: options.offsetY ?? 0,
            scaleX: 1,
            scaleY: 1,
            rotationDeg: 0,
            flipX: false,
            flipY: false,
          },
        }
      : {}),
  });
  await studio.addLayerOfKind("text", safeName);
}

export async function executeAddShapeLayer(
  studio: StudioStateController,
  name: string,
  spec: ShapeLayerSpecDto_Serialize,
  options?: {
    offsetX?: number;
    offsetY?: number;
    onAddShapeLayer?: (name: string, spec: ShapeLayerSpecDto_Serialize) => void | Promise<void>;
  },
): Promise<void> {
  const project = studio.project;
  if (!project) return;
  const safeName = name.trim() || "シェイプレイヤー";

  if (options?.onAddShapeLayer) {
    await options.onAddShapeLayer(safeName, spec);
    return;
  }

  if (studio.clientMode === "tauri") {
    try {
      const updated = await commands.addShapeLayer({
        projectId: project.id,
        name: safeName,
        spec,
      });
      photoProActions.applyTauriSnapshot(updated);
      const newest = updated.layers[updated.layers.length - 1];
      if (newest) {
        studio.setSelectedLayerId(newest.id);
        if (options?.offsetX || options?.offsetY) {
          await executeSetLayerTransform(studio, newest, {
            offsetX: options.offsetX ?? 0,
            offsetY: options.offsetY ?? 0,
            scaleX: 1,
            scaleY: 1,
            rotationDeg: 0,
            flipX: false,
            flipY: false,
          });
        }
      }
      return;
    } catch {
      // Fall back to standard studio layer creation
    }
  }

  photoProActions.queuePendingAttachment({
    baselineLayerIds: project.layers.map((l) => l.id),
    shapeSpec: { ...spec },
    ...(options?.offsetX || options?.offsetY
      ? {
          transform: {
            offsetX: options.offsetX ?? 0,
            offsetY: options.offsetY ?? 0,
            scaleX: 1,
            scaleY: 1,
            rotationDeg: 0,
            flipX: false,
            flipY: false,
          },
        }
      : {}),
  });
  await studio.addLayerOfKind("solid_fill", safeName);
}

export async function executeDuplicateLayer(
  studio: StudioStateController,
  layer: LayerDto_Serialize,
  onDuplicateLayer?: (layerId: string) => void | Promise<void>,
): Promise<void> {
  const project = studio.project;
  if (!project) return;

  if (onDuplicateLayer) {
    await onDuplicateLayer(layer.id);
    return;
  }

  if (studio.clientMode === "tauri") {
    try {
      const updated = await commands.duplicateLayer({
        projectId: project.id,
        layerId: layer.id,
      });
      photoProActions.applyTauriSnapshot(updated);
      const newest = updated.layers[updated.layers.length - 1];
      if (newest) {
        studio.setSelectedLayerId(newest.id);
      }
      return;
    } catch {
      // Fallback below
    }
  }

  const proState = getPhotoProState();
  const transform = resolveEffectiveLayerTransform(layer, proState);
  const effects = resolveEffectiveLayerEffects(layer, proState).map((fx) => ({
    ...fx,
    id: `${fx.id}_copy`,
  }));
  photoProActions.queuePendingAttachment({
    baselineLayerIds: project.layers.map((l) => l.id),
    transform: {
      ...transform,
      offsetX: (transform.offsetX ?? 0) + 20,
      offsetY: (transform.offsetY ?? 0) + 20,
    },
    effects,
    ...(layer.textSpec ? { textSpec: { ...layer.textSpec } } : {}),
    ...(layer.shapeSpec ? { shapeSpec: { ...layer.shapeSpec } } : {}),
  });
  await studio.addLayerOfKind(layer.kind, `${layer.name} のコピー`);
}

export async function executeRemoveLayer(
  studio: StudioStateController,
  layer: LayerDto_Serialize,
  onRemoveLayer?: (layerId: string) => void | Promise<void>,
): Promise<boolean> {
  const project = studio.project;
  if (!project || layer.locked) return false;

  if (onRemoveLayer) {
    await onRemoveLayer(layer.id);
    return true;
  }

  if (studio.clientMode === "tauri") {
    try {
      const updated = await commands.removeLayer({
        projectId: project.id,
        layerId: layer.id,
      });
      photoProActions.applyTauriSnapshot(updated);
      const nextSelected = updated.layers[updated.layers.length - 1]?.id ?? null;
      studio.setSelectedLayerId(nextSelected);
      return true;
    } catch {
      // Fallback below
    }
  }

  photoProActions.markLayerRemoved(layer.id);
  await studio.updateLayer(layer.id, { visible: false });
  const remaining = project.layers.filter(
    (item) => item.id !== layer.id && !getPhotoProState().removedLayerIds[item.id],
  );
  studio.setSelectedLayerId(remaining[remaining.length - 1]?.id ?? null);
  return true;
}

export async function executeRenameLayer(
  studio: StudioStateController,
  layer: LayerDto_Serialize,
  newName: string,
): Promise<void> {
  const project = studio.project;
  const trimmed = newName.trim();
  if (!project || layer.locked || !trimmed || trimmed === layer.name) return;

  if (studio.clientMode === "tauri") {
    try {
      const updated = await commands.renameLayer({
        projectId: project.id,
        layerId: layer.id,
        newName: trimmed,
      });
      photoProActions.applyTauriSnapshot(updated);
    } catch {
      // Continue with studio.updateLayer
    }
  }
  await studio.updateLayer(layer.id, { name: trimmed });
}

export async function executeSetLayerTransform(
  studio: StudioStateController,
  layer: LayerDto_Serialize,
  transform: LayerTransformDto,
  onSetLayerTransform?: (layerId: string, transform: LayerTransformDto) => void | Promise<void>,
): Promise<void> {
  const project = studio.project;
  if (!project || layer.locked) return;

  photoProActions.setLayerTransformOverride(layer.id, transform);

  if (onSetLayerTransform) {
    await onSetLayerTransform(layer.id, transform);
    return;
  }

  if (studio.clientMode === "tauri") {
    try {
      const updated = await commands.setLayerTransform({
        projectId: project.id,
        layerId: layer.id,
        transform,
      });
      photoProActions.applyTauriSnapshot(updated);
    } catch {
      // Keep local preview state
    }
  }
}

export async function executeAddLayerEffect(
  studio: StudioStateController,
  layer: LayerDto_Serialize,
  effect: LayerEffectEntryDto,
  onAddLayerEffect?: (layerId: string, effect: LayerEffectEntryDto) => void | Promise<void>,
): Promise<void> {
  const project = studio.project;
  if (!project || layer.locked) return;

  const existing = resolveEffectiveLayerEffects(layer, getPhotoProState());
  const nextList = existing.some((item) => item.id === effect.id)
    ? existing.map((item) => (item.id === effect.id ? effect : item))
    : [...existing, effect];
  photoProActions.setLayerEffectsList(layer.id, nextList);

  if (onAddLayerEffect) {
    await onAddLayerEffect(layer.id, effect);
    return;
  }

  if (studio.clientMode === "tauri") {
    try {
      const updated = await commands.addLayerEffect({
        projectId: project.id,
        layerId: layer.id,
        effect,
      });
      photoProActions.applyTauriSnapshot(updated);
    } catch {
      // Keep local preview state
    }
  }
}

export async function executeRemoveLayerEffect(
  studio: StudioStateController,
  layer: LayerDto_Serialize,
  effectId: string,
  onRemoveLayerEffect?: (layerId: string, effectId: string) => void | Promise<void>,
): Promise<void> {
  const project = studio.project;
  if (!project || layer.locked) return;

  const existing = resolveEffectiveLayerEffects(layer, getPhotoProState());
  photoProActions.setLayerEffectsList(
    layer.id,
    existing.filter((item) => item.id !== effectId),
  );

  if (onRemoveLayerEffect) {
    await onRemoveLayerEffect(layer.id, effectId);
    return;
  }

  if (studio.clientMode === "tauri") {
    try {
      const updated = await commands.removeLayerEffect({
        projectId: project.id,
        layerId: layer.id,
        effectId,
      });
      photoProActions.applyTauriSnapshot(updated);
    } catch {
      // Keep local preview state
    }
  }
}

export async function fetchTauriPhotoHistogram(
  projectId: string,
): Promise<PhotoHistogramDto | null> {
  try {
    return await commands.getPhotoHistogram(projectId);
  } catch {
    return null;
  }
}
