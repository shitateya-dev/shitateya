import { useSyncExternalStore } from "react";
import type { StudioStateController } from "../../app/useStudioState";
import {
  commands,
  type LayerDto_Serialize,
  type LayerTransformDto,
} from "../../generated/bindings";
import { toCanvasSelectionDto } from "./photoLayerCommands";
import {
  DEFAULT_LAYER_TRANSFORM,
  getPhotoProState,
  photoProActions,
  subscribePhotoProState,
} from "./photoProStore";
import type { SelectionRegion, SelectionShape } from "./selectionGeometry";
import type { Point2D } from "./viewportNavigation";

export type ResizeHandleId = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";
export type TransformHandleId = ResizeHandleId | "rotate" | "move";

export interface LayerBaseExtent {
  width: number;
  height: number;
}

export interface BoundingRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface LayerBoundingBox {
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  rotationDeg: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  aabb: BoundingRect;
  corners: {
    nw: Point2D;
    ne: Point2D;
    se: Point2D;
    sw: Point2D;
  };
  rotateHandle: Point2D;
}

export interface SmartGuideLine {
  axis: "vertical" | "horizontal";
  positionDoc: number;
  label: string;
}

export interface TransformDragResult {
  transform: LayerTransformDto;
  guides: SmartGuideLine[];
}

export interface TranslationSnapOptions {
  snapEnabled?: boolean;
  thresholdDocPx?: number;
  lockAxis?: boolean;
}

export interface ResizeTransformOptions {
  preserveAspect?: boolean;
  snapEnabled?: boolean;
  thresholdDocPx?: number;
}

export interface RotationTransformOptions {
  snapTo15Deg?: boolean;
  snapStepDeg?: number;
}

export interface InvertedSelectionResult {
  selection: SelectionRegion;
  inverted: boolean;
}

export interface PhotoCanvasShortcutInput {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}

export type PhotoCanvasShortcutAction =
  | { type: "brush_decrease"; radiusPx: number }
  | { type: "brush_increase"; radiusPx: number }
  | { type: "selection_clear" }
  | { type: "selection_invert" }
  | null;

export const MIN_TRANSFORM_SCALE = 0.05;
export const MAX_TRANSFORM_SCALE = 5;
export const DEFAULT_SMART_GUIDE_THRESHOLD_PX = 8;
export const ROTATION_SNAP_STEP_DEG = 15;
export const BRUSH_RADIUS_STEP_NORMAL_PX = 4;
export const BRUSH_RADIUS_STEP_COARSE_PX = 12;

export function normalizeRotationDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  let normalized = ((((deg + 180) % 360) + 360) % 360) - 180;
  if (normalized <= -180) {
    normalized = 180;
  }
  const rounded = Math.round(normalized * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function clampTransformScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  const clamped = Math.max(MIN_TRANSFORM_SCALE, Math.min(MAX_TRANSFORM_SCALE, scale));
  return Math.round(clamped * 1000) / 1000;
}

export function isDefaultLayerTransform(transform: LayerTransformDto): boolean {
  return (
    Math.abs(transform.offsetX ?? 0) < 0.01 &&
    Math.abs(transform.offsetY ?? 0) < 0.01 &&
    Math.abs((transform.scaleX ?? 1) - 1) < 0.001 &&
    Math.abs((transform.scaleY ?? 1) - 1) < 0.001 &&
    Math.abs(normalizeRotationDeg(transform.rotationDeg ?? 0)) < 0.01 &&
    !transform.flipX &&
    !transform.flipY
  );
}

export function estimateLayerBaseExtent(
  layer: LayerDto_Serialize | null | undefined,
  canvasWidth: number,
  canvasHeight: number,
  loadedImageSize?: { width: number; height: number } | null,
): LayerBaseExtent {
  const safeW = Math.max(1, Math.round(canvasWidth));
  const safeH = Math.max(1, Math.round(canvasHeight));

  if (layer?.shapeSpec) {
    const specW = layer.shapeSpec.widthPx;
    const specH = layer.shapeSpec.heightPx;
    return {
      width:
        specW !== undefined && specW !== null && specW > 0
          ? Math.max(1, Math.round(specW))
          : Math.max(24, Math.round(safeW * 0.36)),
      height:
        specH !== undefined && specH !== null && specH > 0
          ? Math.max(1, Math.round(specH))
          : Math.max(24, Math.round(safeH * 0.36)),
    };
  }

  if (layer?.textSpec) {
    const lines = (layer.textSpec.text || layer.name || "Text").split("\n");
    const fontSize = Math.max(12, layer.textSpec.fontSize ?? 64);
    const lineHeight = fontSize * (layer.textSpec.lineHeight ?? 1.2);
    const maxChars = Math.max(1, ...lines.map((line) => line.length));
    const estW = Math.min(
      safeW,
      Math.max(Math.min(180, safeW), Math.round(maxChars * fontSize * 0.9)),
    );
    const estH = Math.min(
      safeH,
      Math.max(Math.min(72, safeH), Math.round(lines.length * lineHeight + fontSize * 0.4)),
    );
    return { width: estW, height: estH };
  }

  if (
    loadedImageSize &&
    Number.isFinite(loadedImageSize.width) &&
    Number.isFinite(loadedImageSize.height) &&
    loadedImageSize.width > 0 &&
    loadedImageSize.height > 0
  ) {
    const scale = Math.min(safeW / loadedImageSize.width, safeH / loadedImageSize.height);
    return {
      width: Math.max(16, Math.round(loadedImageSize.width * scale)),
      height: Math.max(16, Math.round(loadedImageSize.height * scale)),
    };
  }

  return { width: safeW, height: safeH };
}

function rotatePointAround(point: Point2D, center: Point2D, angleRad: number): Point2D {
  if (angleRad === 0) return { x: point.x, y: point.y };
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  return {
    x: center.x + dx * cos - dy * sin,
    y: center.y + dx * sin + dy * cos,
  };
}

export function computeLayerBoundingBox(
  baseExtent: LayerBaseExtent,
  transform: LayerTransformDto,
  canvasWidth: number,
  canvasHeight: number,
  rotateHandleOffsetDoc = 48,
): LayerBoundingBox {
  const safeW = Math.max(1, canvasWidth);
  const safeH = Math.max(1, canvasHeight);
  const centerX = safeW / 2 + (transform.offsetX ?? 0);
  const centerY = safeH / 2 + (transform.offsetY ?? 0);
  const width = Math.max(8, baseExtent.width * Math.abs(transform.scaleX ?? 1));
  const height = Math.max(8, baseExtent.height * Math.abs(transform.scaleY ?? 1));
  const rotationDeg = normalizeRotationDeg(transform.rotationDeg ?? 0);
  const rotRad = (rotationDeg * Math.PI) / 180;

  const left = centerX - width / 2;
  const top = centerY - height / 2;
  const right = centerX + width / 2;
  const bottom = centerY + height / 2;
  const center = { x: centerX, y: centerY };

  const nw = rotatePointAround({ x: left, y: top }, center, rotRad);
  const ne = rotatePointAround({ x: right, y: top }, center, rotRad);
  const se = rotatePointAround({ x: right, y: bottom }, center, rotRad);
  const sw = rotatePointAround({ x: left, y: bottom }, center, rotRad);
  const rotateHandle = rotatePointAround(
    { x: centerX, y: top - Math.max(16, rotateHandleOffsetDoc) },
    center,
    rotRad,
  );

  const xs = [nw.x, ne.x, se.x, sw.x];
  const ys = [nw.y, ne.y, se.y, sw.y];

  return {
    centerX,
    centerY,
    width,
    height,
    rotationDeg,
    left,
    top,
    right,
    bottom,
    aabb: {
      left: Math.min(...xs),
      top: Math.min(...ys),
      right: Math.max(...xs),
      bottom: Math.max(...ys),
    },
    corners: { nw, ne, se, sw },
    rotateHandle,
  };
}

export function snapLayerTranslationWithGuides(
  baseExtent: LayerBaseExtent,
  startTransform: LayerTransformDto,
  deltaDocX: number,
  deltaDocY: number,
  canvasWidth: number,
  canvasHeight: number,
  options: TranslationSnapOptions = {},
): TransformDragResult {
  const snapEnabled = options.snapEnabled ?? true;
  const threshold = Math.max(1, options.thresholdDocPx ?? DEFAULT_SMART_GUIDE_THRESHOLD_PX);

  let dx = Number.isFinite(deltaDocX) ? deltaDocX : 0;
  let dy = Number.isFinite(deltaDocY) ? deltaDocY : 0;
  if (options.lockAxis) {
    if (Math.abs(dx) >= Math.abs(dy)) {
      dy = 0;
    } else {
      dx = 0;
    }
  }

  let nextOffsetX = (startTransform.offsetX ?? 0) + dx;
  let nextOffsetY = (startTransform.offsetY ?? 0) + dy;
  const guides: SmartGuideLine[] = [];

  if (snapEnabled) {
    const candidate: LayerTransformDto = {
      ...startTransform,
      offsetX: nextOffsetX,
      offsetY: nextOffsetY,
    };
    const box = computeLayerBoundingBox(baseExtent, candidate, canvasWidth, canvasHeight);

    const verticalCandidates: { delta: number; guide: SmartGuideLine }[] = [
      {
        delta: canvasWidth / 2 - box.centerX,
        guide: { axis: "vertical", positionDoc: canvasWidth / 2, label: "中央 X" },
      },
      {
        delta: 0 - box.aabb.left,
        guide: { axis: "vertical", positionDoc: 0, label: "左端" },
      },
      {
        delta: canvasWidth - box.aabb.right,
        guide: { axis: "vertical", positionDoc: canvasWidth, label: "右端" },
      },
    ];
    let bestV: { delta: number; guide: SmartGuideLine } | null = null;
    for (const item of verticalCandidates) {
      if (Math.abs(item.delta) <= threshold) {
        if (!bestV || Math.abs(item.delta) < Math.abs(bestV.delta)) {
          bestV = item;
        }
      }
    }
    if (bestV) {
      nextOffsetX += bestV.delta;
      guides.push(bestV.guide);
    }

    const horizontalCandidates: { delta: number; guide: SmartGuideLine }[] = [
      {
        delta: canvasHeight / 2 - box.centerY,
        guide: { axis: "horizontal", positionDoc: canvasHeight / 2, label: "中央 Y" },
      },
      {
        delta: 0 - box.aabb.top,
        guide: { axis: "horizontal", positionDoc: 0, label: "上端" },
      },
      {
        delta: canvasHeight - box.aabb.bottom,
        guide: { axis: "horizontal", positionDoc: canvasHeight, label: "下端" },
      },
    ];
    let bestH: { delta: number; guide: SmartGuideLine } | null = null;
    for (const item of horizontalCandidates) {
      if (Math.abs(item.delta) <= threshold) {
        if (!bestH || Math.abs(item.delta) < Math.abs(bestH.delta)) {
          bestH = item;
        }
      }
    }
    if (bestH) {
      nextOffsetY += bestH.delta;
      guides.push(bestH.guide);
    }
  }

  return {
    transform: {
      ...startTransform,
      offsetX: Math.round(nextOffsetX),
      offsetY: Math.round(nextOffsetY),
    },
    guides,
  };
}

function resolveHandleDirections(handle: ResizeHandleId): { dirX: -1 | 0 | 1; dirY: -1 | 0 | 1 } {
  switch (handle) {
    case "nw":
      return { dirX: -1, dirY: -1 };
    case "n":
      return { dirX: 0, dirY: -1 };
    case "ne":
      return { dirX: 1, dirY: -1 };
    case "e":
      return { dirX: 1, dirY: 0 };
    case "se":
      return { dirX: 1, dirY: 1 };
    case "s":
      return { dirX: 0, dirY: 1 };
    case "sw":
      return { dirX: -1, dirY: 1 };
    case "w":
      return { dirX: -1, dirY: 0 };
  }
}

export function computeLayerResizeTransform(
  baseExtent: LayerBaseExtent,
  startTransform: LayerTransformDto,
  handle: ResizeHandleId,
  deltaDocX: number,
  deltaDocY: number,
  canvasWidth: number,
  canvasHeight: number,
  options: ResizeTransformOptions = {},
): TransformDragResult {
  const preserveAspect = options.preserveAspect ?? false;
  const snapEnabled = options.snapEnabled ?? true;
  const threshold = Math.max(1, options.thresholdDocPx ?? DEFAULT_SMART_GUIDE_THRESHOLD_PX);

  const safeBaseW = Math.max(1, baseExtent.width);
  const safeBaseH = Math.max(1, baseExtent.height);
  const startScaleX = clampTransformScale(startTransform.scaleX ?? 1);
  const startScaleY = clampTransformScale(startTransform.scaleY ?? 1);
  const startW = safeBaseW * startScaleX;
  const startH = safeBaseH * startScaleY;
  const rotDeg = normalizeRotationDeg(startTransform.rotationDeg ?? 0);
  const rotRad = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(rotRad);
  const sin = Math.sin(rotRad);

  const safeDx = Number.isFinite(deltaDocX) ? deltaDocX : 0;
  const safeDy = Number.isFinite(deltaDocY) ? deltaDocY : 0;

  // Convert document delta into layer's local unrotated frame
  const localDx = safeDx * cos + safeDy * sin;
  const localDy = -safeDx * sin + safeDy * cos;

  const { dirX, dirY } = resolveHandleDirections(handle);
  const isCorner = dirX !== 0 && dirY !== 0;

  let desiredW = dirX !== 0 ? startW + localDx * dirX : startW;
  let desiredH = dirY !== 0 ? startH + localDy * dirY : startH;
  const guides: SmartGuideLine[] = [];

  // Optional smart-guide edge snapping for unrotated layers (disabled when aspect-locked corner to preserve exact ratio)
  const isAxisAligned = Math.abs(rotDeg) < 0.01;
  if (snapEnabled && isAxisAligned && !(preserveAspect && isCorner)) {
    const startCenterX = canvasWidth / 2 + (startTransform.offsetX ?? 0);
    const startCenterY = canvasHeight / 2 + (startTransform.offsetY ?? 0);
    const startLeft = startCenterX - startW / 2;
    const startRight = startCenterX + startW / 2;
    const startTop = startCenterY - startH / 2;
    const startBottom = startCenterY + startH / 2;

    if (dirX === 1) {
      const candidateRight = startLeft + desiredW;
      const targets = [
        { pos: canvasWidth, label: "右端" },
        { pos: canvasWidth / 2, label: "中央 X" },
      ];
      for (const target of targets) {
        if (Math.abs(candidateRight - target.pos) <= threshold) {
          desiredW = target.pos - startLeft;
          guides.push({ axis: "vertical", positionDoc: target.pos, label: target.label });
          break;
        }
      }
    } else if (dirX === -1) {
      const candidateLeft = startRight - desiredW;
      const targets = [
        { pos: 0, label: "左端" },
        { pos: canvasWidth / 2, label: "中央 X" },
      ];
      for (const target of targets) {
        if (Math.abs(candidateLeft - target.pos) <= threshold) {
          desiredW = startRight - target.pos;
          guides.push({ axis: "vertical", positionDoc: target.pos, label: target.label });
          break;
        }
      }
    }

    if (dirY === 1) {
      const candidateBottom = startTop + desiredH;
      const targets = [
        { pos: canvasHeight, label: "下端" },
        { pos: canvasHeight / 2, label: "中央 Y" },
      ];
      for (const target of targets) {
        if (Math.abs(candidateBottom - target.pos) <= threshold) {
          desiredH = target.pos - startTop;
          guides.push({ axis: "horizontal", positionDoc: target.pos, label: target.label });
          break;
        }
      }
    } else if (dirY === -1) {
      const candidateTop = startBottom - desiredH;
      const targets = [
        { pos: 0, label: "上端" },
        { pos: canvasHeight / 2, label: "中央 Y" },
      ];
      for (const target of targets) {
        if (Math.abs(candidateTop - target.pos) <= threshold) {
          desiredH = startBottom - target.pos;
          guides.push({ axis: "horizontal", positionDoc: target.pos, label: target.label });
          break;
        }
      }
    }
  }

  let nextScaleX = startScaleX;
  let nextScaleY = startScaleY;

  if (preserveAspect && isCorner) {
    const ratioX = desiredW / Math.max(1, startW);
    const ratioY = desiredH / Math.max(1, startH);
    const chosenRatio =
      Math.abs(localDx / Math.max(1, startW)) >= Math.abs(localDy / Math.max(1, startH))
        ? ratioX
        : ratioY;
    const minRatio = Math.max(
      MIN_TRANSFORM_SCALE / Math.max(0.001, startScaleX),
      MIN_TRANSFORM_SCALE / Math.max(0.001, startScaleY),
    );
    const maxRatio = Math.min(
      MAX_TRANSFORM_SCALE / Math.max(0.001, startScaleX),
      MAX_TRANSFORM_SCALE / Math.max(0.001, startScaleY),
    );
    const safeRatio = Math.max(
      minRatio,
      Math.min(maxRatio, Number.isFinite(chosenRatio) ? chosenRatio : 1),
    );
    nextScaleX = clampTransformScale(startScaleX * safeRatio);
    nextScaleY = clampTransformScale(startScaleY * safeRatio);
  } else {
    if (dirX !== 0) {
      nextScaleX = clampTransformScale(desiredW / safeBaseW);
    }
    if (dirY !== 0) {
      nextScaleY = clampTransformScale(desiredH / safeBaseH);
    }
  }

  const actualDeltaW = safeBaseW * nextScaleX - startW;
  const actualDeltaH = safeBaseH * nextScaleY - startH;

  // Keep opposite edge/corner pinned by shifting center half the size change in local frame
  const localCenterShiftX = (actualDeltaW / 2) * dirX;
  const localCenterShiftY = (actualDeltaH / 2) * dirY;
  const docCenterShiftX = localCenterShiftX * cos - localCenterShiftY * sin;
  const docCenterShiftY = localCenterShiftX * sin + localCenterShiftY * cos;

  return {
    transform: {
      ...startTransform,
      offsetX: Math.round((startTransform.offsetX ?? 0) + docCenterShiftX),
      offsetY: Math.round((startTransform.offsetY ?? 0) + docCenterShiftY),
      scaleX: nextScaleX,
      scaleY: nextScaleY,
    },
    guides,
  };
}

export function computeLayerRotationTransform(
  centerDoc: Point2D,
  startPointerDoc: Point2D,
  currentPointerDoc: Point2D,
  startTransform: LayerTransformDto,
  options: RotationTransformOptions = {},
): LayerTransformDto {
  const startAngle = Math.atan2(startPointerDoc.y - centerDoc.y, startPointerDoc.x - centerDoc.x);
  const currentAngle = Math.atan2(
    currentPointerDoc.y - centerDoc.y,
    currentPointerDoc.x - centerDoc.x,
  );
  const deltaDeg = ((currentAngle - startAngle) * 180) / Math.PI;
  const rawDeg = (startTransform.rotationDeg ?? 0) + deltaDeg;

  const snapStep = Math.max(1, options.snapStepDeg ?? ROTATION_SNAP_STEP_DEG);
  const finalDeg = options.snapTo15Deg
    ? Math.round(rawDeg / snapStep) * snapStep
    : Math.round(rawDeg);

  return {
    ...startTransform,
    rotationDeg: normalizeRotationDeg(finalDeg),
  };
}

export function computeBrushCursorDiameterPx(
  brushRadiusPx: number,
  displayWidth: number,
  canvasWidth: number,
): number {
  const safeRadius = Number.isFinite(brushRadiusPx) ? Math.max(1, brushRadiusPx) : 24;
  const scale = Math.max(0.01, displayWidth) / Math.max(1, canvasWidth);
  return Math.max(4, Math.round(safeRadius * 2 * scale));
}

export function stepBrushRadius(
  currentRadiusPx: number,
  direction: "decrease" | "increase",
  coarse = false,
): number {
  const step = coarse ? BRUSH_RADIUS_STEP_COARSE_PX : BRUSH_RADIUS_STEP_NORMAL_PX;
  const base = Number.isFinite(currentRadiusPx) ? currentRadiusPx : 24;
  const next = direction === "increase" ? base + step : base - step;
  return Math.max(1, Math.min(200, Math.round(next)));
}

export function resolvePhotoCanvasShortcut(
  input: PhotoCanvasShortcutInput,
  currentBrushRadiusPx: number,
): PhotoCanvasShortcutAction {
  const mod = Boolean(input.metaKey || input.ctrlKey);
  const alt = Boolean(input.altKey);
  const shift = Boolean(input.shiftKey);
  const lower = input.key.toLowerCase();

  if (mod && !alt && !shift && lower === "d") {
    return { type: "selection_clear" };
  }
  if (mod && !alt && shift && lower === "i") {
    return { type: "selection_invert" };
  }
  if (!mod && !alt && input.key === "[") {
    return {
      type: "brush_decrease",
      radiusPx: stepBrushRadius(currentBrushRadiusPx, "decrease", shift),
    };
  }
  if (!mod && !alt && input.key === "]") {
    return {
      type: "brush_increase",
      radiusPx: stepBrushRadius(currentBrushRadiusPx, "increase", shift),
    };
  }
  return null;
}

export function computeInvertedSelection(
  selection: SelectionRegion | null,
  currentlyInverted: boolean,
  canvasWidth: number,
  canvasHeight: number,
  defaultShape: SelectionShape = "rect",
  featherPx = 0,
): InvertedSelectionResult {
  const safeW = Math.max(2, Math.round(canvasWidth));
  const safeH = Math.max(2, Math.round(canvasHeight));
  if (!selection) {
    return {
      selection: {
        shape: defaultShape,
        x: 0,
        y: 0,
        width: safeW,
        height: safeH,
        featherPx: Math.max(0, Math.min(100, Math.round(featherPx))),
      },
      inverted: false,
    };
  }
  return {
    selection: { ...selection },
    inverted: !currentlyInverted,
  };
}

// Lightweight external store for selection inversion flag (synced with photoProStore lifecycle)
let selectionInverted = false;
const selectionInvertedListeners = new Set<() => void>();

function emitSelectionInverted(): void {
  for (const listener of selectionInvertedListeners) {
    listener();
  }
}

subscribePhotoProState(() => {
  if (!getPhotoProState().selection && selectionInverted) {
    selectionInverted = false;
    emitSelectionInverted();
  }
});

export function getSelectionInverted(): boolean {
  if (!getPhotoProState().selection) return false;
  return selectionInverted;
}

export function setSelectionInverted(next: boolean): void {
  const normalized = Boolean(next);
  if (selectionInverted === normalized) return;
  selectionInverted = normalized;
  emitSelectionInverted();
}

function subscribeSelectionInverted(listener: () => void): () => void {
  selectionInvertedListeners.add(listener);
  return () => {
    selectionInvertedListeners.delete(listener);
  };
}

export function useSelectionInverted(hasSelection: boolean): boolean {
  const raw = useSyncExternalStore(
    subscribeSelectionInverted,
    getSelectionInverted,
    getSelectionInverted,
  );
  return hasSelection && raw;
}

export async function executeClearSelection(studio: StudioStateController): Promise<void> {
  setSelectionInverted(false);
  photoProActions.clearSelection();
  if (studio.clientMode === "tauri" && studio.project) {
    try {
      const updated = await commands.clearSelection({ projectId: studio.project.id });
      photoProActions.applyTauriSnapshot(updated);
    } catch {
      // Keep local cleared state
    }
  }
}

export async function executeInvertSelection(
  studio: StudioStateController,
  canvasWidth: number,
  canvasHeight: number,
): Promise<InvertedSelectionResult> {
  const proState = getPhotoProState();
  const hadSelection = Boolean(proState.selection);
  const result = computeInvertedSelection(
    proState.selection,
    getSelectionInverted(),
    canvasWidth,
    canvasHeight,
    proState.marqueeShape,
    proState.marqueeFeatherPx,
  );

  if (!hadSelection) {
    setSelectionInverted(false);
    photoProActions.setSelection(result.selection);
  } else {
    setSelectionInverted(result.inverted);
    if (studio.clientMode === "tauri" && studio.project) {
      try {
        const updated = await commands.setSelection({
          projectId: studio.project.id,
          selection: {
            ...toCanvasSelectionDto(result.selection, studio.project.canvas),
            inverted: result.inverted,
          },
        });
        photoProActions.applyTauriSnapshot(updated);
      } catch {
        // Keep local inverted selection state
      }
    }
  }

  return result;
}

export function createResetLayerTransform(): LayerTransformDto {
  return { ...DEFAULT_LAYER_TRANSFORM };
}
