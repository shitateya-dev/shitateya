import type { StudioStateController } from "../../app/useStudioState";
import {
  type AppendLayerBrushStrokeInput,
  type CanvasSelectionDto,
  type ClearLayerBrushStrokesInput,
  type ClearSelectionInput,
  type CurveControlPointDto,
  commands,
  type LayerBrushStrokeDto,
  type LayerDto_Serialize,
  type LayerEffectEntryDto,
  type LayerTransformDto,
  type PhotoHistogramDto,
  type PreviewMetaDto,
  type ProjectSnapshotDto_Serialize,
  type ProjectToneCurveDto,
  type SampledPixelDto,
  type SamplePhotoPixelInput,
  type SetSelectionInput,
  type SetToneCurveInput,
  type ShapeLayerSpecDto_Serialize,
  type TextLayerSpecDto_Serialize,
  type UpdateShapeLayerInput_Deserialize,
  type UpdateTextLayerInput_Deserialize,
} from "../../generated/bindings";
import type {
  ShapeLayerUpdatePatch,
  TextLayerUpdatePatch,
} from "../inspector/textShapeEditorModel";
import {
  type CurveControlPoint,
  normalizeCurvePoints,
  type ToneCurveState,
} from "../inspector/toneCurveMath";
import { recoveryStoreActions } from "../recovery/recoveryStore";
import {
  classifyPhotoError,
  formatPhotoDiagnosticSummary,
  type PhotoErrorDiagnostic,
} from "./photoErrorDiagnostics";
import {
  getPhotoProState,
  type PhotoRetouchIpcBridge,
  photoProActions,
  resolveEffectiveLayerEffects,
  resolveEffectiveLayerTransform,
} from "./photoProStore";
import {
  type BrushStrokeRecord,
  createSampledColor,
  type SampledPixelColor,
  type SelectionRegion,
} from "./selectionGeometry";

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

  if (studio.addTextLayer) {
    const newest = await studio.addTextLayer(safeName, spec);
    if (newest && (options?.offsetX || options?.offsetY)) {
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
    x?: number;
    y?: number;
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

  if (studio.addShapeLayer) {
    const newest = await studio.addShapeLayer(safeName, spec, {
      ...(options?.x !== undefined ? { x: options.x } : {}),
      ...(options?.y !== undefined ? { y: options.y } : {}),
    });
    if (
      newest &&
      (options?.offsetX || options?.offsetY) &&
      options?.x === undefined &&
      options?.y === undefined
    ) {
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
    return;
  }

  if (studio.clientMode === "tauri") {
    try {
      const updated = await commands.addShapeLayer({
        projectId: project.id,
        name: safeName,
        spec,
        ...(options?.x !== undefined ? { x: options.x } : {}),
        ...(options?.y !== undefined ? { y: options.y } : {}),
      });
      photoProActions.applyTauriSnapshot(updated);
      const newest = updated.layers[updated.layers.length - 1];
      if (newest) {
        studio.setSelectedLayerId(newest.id);
        if (
          (options?.offsetX || options?.offsetY) &&
          options?.x === undefined &&
          options?.y === undefined
        ) {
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

export function buildUpdateTextLayerCommandInput(
  projectId: string,
  layerId: string,
  spec: TextLayerSpecDto_Serialize,
): UpdateTextLayerInput_Deserialize {
  return {
    projectId,
    layerId,
    text: spec.text,
    fontFamily: spec.fontFamily,
    fontSize: spec.fontSize,
    colorHex: spec.colorHex,
    align: spec.align,
    lineHeight: spec.lineHeight,
    ...(spec.outlineColorHex
      ? { outlineColorHex: spec.outlineColorHex, clearOutlineColor: false }
      : { clearOutlineColor: true }),
    outlineWidth: spec.outlineWidth,
  };
}

export function buildUpdateShapeLayerCommandInput(
  projectId: string,
  layerId: string,
  spec: ShapeLayerSpecDto_Serialize,
  geometry?: { x?: number; y?: number },
): UpdateShapeLayerInput_Deserialize {
  return {
    projectId,
    layerId,
    kind: spec.kind,
    ...(spec.fillHex ? { fillHex: spec.fillHex, clearFill: false } : { clearFill: true }),
    ...(spec.strokeHex ? { strokeHex: spec.strokeHex, clearStroke: false } : { clearStroke: true }),
    strokeWidth: spec.strokeWidth,
    cornerRadius: spec.cornerRadius,
    ...(spec.widthPx !== undefined && spec.widthPx !== null ? { widthPx: spec.widthPx } : {}),
    ...(spec.heightPx !== undefined && spec.heightPx !== null ? { heightPx: spec.heightPx } : {}),
    ...(geometry?.x !== undefined ? { x: geometry.x } : {}),
    ...(geometry?.y !== undefined ? { y: geometry.y } : {}),
  };
}

export async function executeUpdateTextLayer(
  studio: StudioStateController,
  layer: LayerDto_Serialize,
  patch: TextLayerUpdatePatch,
  onUpdateTextLayer?: (patch: TextLayerUpdatePatch) => void | Promise<void>,
): Promise<void> {
  const project = studio.project;
  if (!project || layer.locked) return;
  if (patch.textSpec.text.trim().length === 0) return;

  const input = buildUpdateTextLayerCommandInput(project.id, layer.id, patch.textSpec);
  const { projectId: _projectId, layerId: _layerId, ...partialPatch } = input;

  if (studio.updateTextLayer) {
    await studio.updateTextLayer(layer.id, partialPatch);
  } else if (studio.clientMode === "tauri") {
    try {
      const updated = await commands.updateTextLayer(input);
      photoProActions.applyTauriSnapshot(updated);
    } catch {
      photoProActions.attachLayerMeta(layer.id, {
        baselineLayerIds: [],
        textSpec: patch.textSpec,
      });
    }
  } else {
    photoProActions.attachLayerMeta(layer.id, {
      baselineLayerIds: [],
      textSpec: patch.textSpec,
    });
  }

  await onUpdateTextLayer?.(patch);
}

export async function executeUpdateShapeLayer(
  studio: StudioStateController,
  layer: LayerDto_Serialize,
  patch: ShapeLayerUpdatePatch,
  onUpdateShapeLayer?: (patch: ShapeLayerUpdatePatch) => void | Promise<void>,
): Promise<void> {
  const project = studio.project;
  if (!project || layer.locked) return;
  if (!patch.shapeSpec.fillHex && !patch.shapeSpec.strokeHex) return;

  const input = buildUpdateShapeLayerCommandInput(
    project.id,
    layer.id,
    patch.shapeSpec,
    patch.geometry,
  );
  const { projectId: _projectId, layerId: _layerId, ...partialPatch } = input;

  if (studio.updateShapeLayer) {
    await studio.updateShapeLayer(layer.id, partialPatch);
  } else if (studio.clientMode === "tauri") {
    try {
      const updated = await commands.updateShapeLayer(input);
      photoProActions.applyTauriSnapshot(updated);
    } catch {
      photoProActions.attachLayerMeta(layer.id, {
        baselineLayerIds: [],
        shapeSpec: patch.shapeSpec,
      });
    }
  } else {
    photoProActions.attachLayerMeta(layer.id, {
      baselineLayerIds: [],
      shapeSpec: patch.shapeSpec,
    });
  }

  await onUpdateShapeLayer?.(patch);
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
  const shiftedTransform: LayerTransformDto = {
    ...transform,
    offsetX: (transform.offsetX ?? 0) + 20,
    offsetY: (transform.offsetY ?? 0) + 20,
  };
  const copyName = `${layer.name} のコピー`;

  if (layer.shapeSpec && studio.addShapeLayer) {
    const newest = await studio.addShapeLayer(copyName, { ...layer.shapeSpec });
    if (newest) {
      await executeSetLayerTransform(studio, newest, shiftedTransform);
      if (effects.length > 0) {
        photoProActions.setLayerEffectsList(newest.id, effects);
      }
    }
    return;
  }

  if (layer.textSpec && studio.addTextLayer) {
    const newest = await studio.addTextLayer(copyName, { ...layer.textSpec });
    if (newest) {
      await executeSetLayerTransform(studio, newest, shiftedTransform);
      if (effects.length > 0) {
        photoProActions.setLayerEffectsList(newest.id, effects);
      }
    }
    return;
  }

  photoProActions.queuePendingAttachment({
    baselineLayerIds: project.layers.map((l) => l.id),
    transform: shiftedTransform,
    effects,
    ...(layer.textSpec ? { textSpec: { ...layer.textSpec } } : {}),
    ...(layer.shapeSpec ? { shapeSpec: { ...layer.shapeSpec } } : {}),
  });
  await studio.addLayerOfKind(layer.kind, copyName);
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

export interface PhotoDiagnosticsBackend {
  getPreviewMeta: (projectId: string) => Promise<PreviewMetaDto>;
  getPhotoHistogram: (projectId: string) => Promise<PhotoHistogramDto>;
  samplePhotoPixel: (input: SamplePhotoPixelInput) => Promise<SampledPixelDto>;
}

export type PhotoPreviewProbeResult =
  { ok: true; meta: PreviewMetaDto } | { ok: false; diagnostic: PhotoErrorDiagnostic };

export type PhotoHistogramFetchResult =
  { ok: true; histogram: PhotoHistogramDto } | { ok: false; diagnostic: PhotoErrorDiagnostic };

export type PhotoEyedropperSampleResult =
  { ok: true; color: SampledPixelColor } | { ok: false; diagnostic: PhotoErrorDiagnostic };

function notifyPhotoDiagnosticToast(diagnostic: PhotoErrorDiagnostic): void {
  recoveryStoreActions.pushToast({
    severity: "error",
    title: diagnostic.title,
    message: formatPhotoDiagnosticSummary(diagnostic),
    autoDismissMs: null,
  });
}

export async function probeTauriPhotoPreview(
  projectId: string,
  backend: Pick<PhotoDiagnosticsBackend, "getPreviewMeta"> = commands,
): Promise<PhotoPreviewProbeResult> {
  try {
    const meta = await backend.getPreviewMeta(projectId);
    photoProActions.setPreviewDiagnostic(null);
    return { ok: true, meta };
  } catch (err) {
    const diagnostic = classifyPhotoError(err, "preview");
    photoProActions.setPreviewDiagnostic(diagnostic);
    return { ok: false, diagnostic };
  }
}

export async function retryTauriPhotoPreview(
  projectId: string,
  backend: Pick<PhotoDiagnosticsBackend, "getPreviewMeta"> = commands,
): Promise<PhotoPreviewProbeResult> {
  const probed = await probeTauriPhotoPreview(projectId, backend);
  if (probed.ok) {
    photoProActions.requestPreviewReload();
  }
  return probed;
}

export async function fetchTauriPhotoHistogramWithDiagnostic(
  projectId: string,
  backend: Pick<PhotoDiagnosticsBackend, "getPhotoHistogram"> = commands,
  options?: { notifyToast?: boolean },
): Promise<PhotoHistogramFetchResult> {
  try {
    const histogram = await backend.getPhotoHistogram(projectId);
    photoProActions.setHistogramDiagnostic(null);
    return { ok: true, histogram };
  } catch (err) {
    const diagnostic = classifyPhotoError(err, "histogram");
    photoProActions.setHistogramDiagnostic(diagnostic);
    if (options?.notifyToast !== false) {
      notifyPhotoDiagnosticToast(diagnostic);
    }
    return { ok: false, diagnostic };
  }
}

export async function fetchTauriPhotoHistogram(
  projectId: string,
  backend: Pick<PhotoDiagnosticsBackend, "getPhotoHistogram"> = commands,
): Promise<PhotoHistogramDto | null> {
  const result = await fetchTauriPhotoHistogramWithDiagnostic(projectId, backend, {
    notifyToast: false,
  });
  return result.ok ? result.histogram : null;
}

export interface PhotoRetouchCommandsBackend {
  setToneCurve: (input: SetToneCurveInput) => Promise<ProjectSnapshotDto_Serialize>;
  setSelection: (input: SetSelectionInput) => Promise<ProjectSnapshotDto_Serialize>;
  clearSelection: (input: ClearSelectionInput) => Promise<ProjectSnapshotDto_Serialize>;
  appendLayerBrushStroke: (
    input: AppendLayerBrushStrokeInput,
  ) => Promise<ProjectSnapshotDto_Serialize>;
  clearLayerBrushStrokes: (
    input: ClearLayerBrushStrokesInput,
  ) => Promise<ProjectSnapshotDto_Serialize>;
  samplePhotoPixel: (input: SamplePhotoPixelInput) => Promise<SampledPixelDto>;
}

function normalizeCurvePointsToUnit(points: readonly CurveControlPoint[]): CurveControlPointDto[] {
  const normalized = normalizeCurvePoints(points);
  const mapped: CurveControlPointDto[] = [];
  for (const pt of normalized) {
    const x = Math.max(0, Math.min(1, Number((pt.x / 255).toFixed(6))));
    const y = Math.max(0, Math.min(1, Number((pt.y / 255).toFixed(6))));
    const prev = mapped[mapped.length - 1];
    if (prev && prev.x !== null && x <= prev.x) {
      prev.y = y;
    } else {
      mapped.push({ x, y });
    }
  }
  if (mapped.length < 2) {
    return [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ];
  }
  return mapped;
}

export function toProjectToneCurveDto(toneCurve: ToneCurveState): ProjectToneCurveDto {
  return {
    rgb: normalizeCurvePointsToUnit(toneCurve.rgb),
    red: normalizeCurvePointsToUnit(toneCurve.r),
    green: normalizeCurvePointsToUnit(toneCurve.g),
    blue: normalizeCurvePointsToUnit(toneCurve.b),
  };
}

export function toCanvasSelectionDto(
  selection: SelectionRegion,
  canvas?: { width: number; height: number },
): CanvasSelectionDto {
  const maxW = canvas && canvas.width > 0 ? canvas.width : Number.POSITIVE_INFINITY;
  const maxH = canvas && canvas.height > 0 ? canvas.height : Number.POSITIVE_INFINITY;
  const x = Math.max(0, Math.min(maxW - 1, Math.round(selection.x)));
  const y = Math.max(0, Math.min(maxH - 1, Math.round(selection.y)));
  const width = Math.max(1, Math.min(maxW - x, Math.round(selection.width)));
  const height = Math.max(1, Math.min(maxH - y, Math.round(selection.height)));
  return {
    shape: selection.shape === "ellipse" ? "ellipse" : "rectangle",
    x,
    y,
    width,
    height,
    featherPx: Math.max(0, Math.min(1024, selection.featherPx)),
    inverted: false,
  };
}

function normalizeBrushHex(hex: string): string {
  const trimmed = hex.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  return "#ffffff";
}

export function toLayerBrushStrokeDto(stroke: BrushStrokeRecord): LayerBrushStrokeDto {
  return {
    id: stroke.id.trim() || `stroke_${Date.now().toString(36)}`,
    mode: stroke.mode === "brush" ? "paint" : stroke.mode,
    colorHex: normalizeBrushHex(stroke.colorHex),
    radiusPx: Math.max(1, Math.min(2048, stroke.radiusPx)),
    hardness: Math.max(0, Math.min(1, stroke.hardness)),
    opacity: Math.max(0, Math.min(1, stroke.opacity)),
    points:
      stroke.points.length > 0
        ? stroke.points.map((pt) => ({ x: pt.x, y: pt.y }))
        : [{ x: 0, y: 0 }],
  };
}

export async function executeSetToneCurve(
  projectId: string,
  toneCurve: ToneCurveState,
  backend: Pick<PhotoRetouchCommandsBackend, "setToneCurve"> = commands,
): Promise<ProjectSnapshotDto_Serialize | null> {
  try {
    const updated = await backend.setToneCurve({
      projectId,
      toneCurve: toProjectToneCurveDto(toneCurve),
    });
    photoProActions.applyTauriSnapshot(updated);
    return updated;
  } catch {
    return null;
  }
}

export async function executeSetSelection(
  projectId: string,
  selection: SelectionRegion | null,
  canvas?: { width: number; height: number },
  backend: Pick<PhotoRetouchCommandsBackend, "setSelection" | "clearSelection"> = commands,
): Promise<ProjectSnapshotDto_Serialize | null> {
  try {
    const updated = selection
      ? await backend.setSelection({
          projectId,
          selection: toCanvasSelectionDto(selection, canvas),
        })
      : await backend.clearSelection({ projectId });
    photoProActions.applyTauriSnapshot(updated);
    return updated;
  } catch {
    return null;
  }
}

export async function executeAppendLayerBrushStroke(
  projectId: string,
  layerId: string,
  stroke: BrushStrokeRecord,
  backend: Pick<PhotoRetouchCommandsBackend, "appendLayerBrushStroke"> = commands,
): Promise<ProjectSnapshotDto_Serialize | null> {
  try {
    const updated = await backend.appendLayerBrushStroke({
      projectId,
      layerId,
      stroke: toLayerBrushStrokeDto(stroke),
    });
    photoProActions.applyTauriSnapshot(updated);
    return updated;
  } catch {
    return null;
  }
}

export async function executeClearLayerBrushStrokes(
  projectId: string,
  layerId: string,
  backend: Pick<PhotoRetouchCommandsBackend, "clearLayerBrushStrokes"> = commands,
): Promise<ProjectSnapshotDto_Serialize | null> {
  try {
    const updated = await backend.clearLayerBrushStrokes({
      projectId,
      layerId,
    });
    photoProActions.applyTauriSnapshot(updated);
    return updated;
  } catch {
    return null;
  }
}

export async function executeSamplePhotoPixelWithDiagnostic(
  projectId: string,
  x: number,
  y: number,
  backend: Pick<PhotoRetouchCommandsBackend, "samplePhotoPixel"> = commands,
  options?: { notifyToast?: boolean },
): Promise<PhotoEyedropperSampleResult> {
  try {
    const dto = await backend.samplePhotoPixel({
      projectId,
      x: Math.max(0, Math.round(x)),
      y: Math.max(0, Math.round(y)),
    });
    const color = createSampledColor(dto.x, dto.y, dto.r, dto.g, dto.b, dto.a);
    photoProActions.setEyedropperDiagnostic(null);
    return { ok: true, color };
  } catch (err) {
    const diagnostic = classifyPhotoError(err, "eyedropper");
    photoProActions.setEyedropperDiagnostic(diagnostic);
    if (options?.notifyToast !== false) {
      notifyPhotoDiagnosticToast(diagnostic);
    }
    return { ok: false, diagnostic };
  }
}

export async function executeSamplePhotoPixel(
  projectId: string,
  x: number,
  y: number,
  backend: Pick<PhotoRetouchCommandsBackend, "samplePhotoPixel"> = commands,
): Promise<SampledPixelColor | null> {
  try {
    const dto = await backend.samplePhotoPixel({
      projectId,
      x: Math.max(0, Math.round(x)),
      y: Math.max(0, Math.round(y)),
    });
    const color = createSampledColor(dto.x, dto.y, dto.r, dto.g, dto.b, dto.a);
    if (getPhotoProState().eyedropperDiagnostic !== null) {
      photoProActions.setEyedropperDiagnostic(null);
    }
    return color;
  } catch (err) {
    const diagnostic = classifyPhotoError(err, "eyedropper");
    photoProActions.setEyedropperDiagnostic(diagnostic);
    notifyPhotoDiagnosticToast(diagnostic);
    return null;
  }
}

export function createTauriPhotoRetouchBridge(
  backend: PhotoRetouchCommandsBackend = commands,
): PhotoRetouchIpcBridge {
  return {
    setToneCurve: (projectId, toneCurve) => executeSetToneCurve(projectId, toneCurve, backend),
    setSelection: (projectId, selection, canvas) =>
      executeSetSelection(projectId, selection, canvas, backend),
    appendLayerBrushStroke: (projectId, layerId, stroke) =>
      executeAppendLayerBrushStroke(projectId, layerId, stroke, backend),
    clearLayerBrushStrokes: (projectId, layerId) =>
      executeClearLayerBrushStrokes(projectId, layerId, backend),
    samplePhotoPixel: (projectId, x, y) => executeSamplePhotoPixel(projectId, x, y, backend),
  };
}
