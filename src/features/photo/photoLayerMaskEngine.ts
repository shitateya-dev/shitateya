import type { BrushStrokeRecord, SelectionRegion } from "./selectionGeometry";

export interface LayerMaskDisplayState {
  readonly disabled: boolean;
  readonly inverted: boolean;
  readonly overlayRubylith: boolean;
}

export const DEFAULT_LAYER_MASK_DISPLAY_STATE: LayerMaskDisplayState = {
  disabled: false,
  inverted: false,
  overlayRubylith: false,
};

export interface LayerVisibilityLike {
  readonly id: string;
  readonly visible: boolean;
}

export interface LayerSoloSnapshot {
  readonly layerId: string;
  readonly previousVisibility: Readonly<Record<string, boolean>>;
}

export interface LayerVisibilityUpdate {
  readonly layerId: string;
  readonly visible: boolean;
}

export interface LayerSoloToggleResult {
  readonly nextSolo: LayerSoloSnapshot | null;
  readonly visibilityUpdates: readonly LayerVisibilityUpdate[];
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function isInsideSelection(
  px: number,
  py: number,
  selection: SelectionRegion,
  scaleX: number,
  scaleY: number,
): boolean {
  const sx = selection.x * scaleX;
  const sy = selection.y * scaleY;
  const sw = selection.width * scaleX;
  const sh = selection.height * scaleY;
  if (sw <= 0 || sh <= 0) return false;
  if (selection.shape === "ellipse") {
    const cx = sx + sw / 2;
    const cy = sy + sh / 2;
    const rx = sw / 2;
    const ry = sh / 2;
    const dx = (px - cx) / rx;
    const dy = (py - cy) / ry;
    return dx * dx + dy * dy <= 1;
  }
  return px >= sx && px <= sx + sw && py >= sy && py <= sy + sh;
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-6) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  const t = clamp01(((px - ax) * dx + (py - ay) * dy) / lenSq);
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

function softBrushFalloff(dist: number, radius: number, hardness: number): number {
  if (radius <= 0 || dist >= radius) return 0;
  const inner = clamp01(hardness) * 0.85 * radius;
  if (dist <= inner) return 1;
  const span = Math.max(1e-4, radius - inner);
  const u = (dist - inner) / span;
  return 1 - u * u * (3 - 2 * u);
}

/**
 * Filter strokes belonging to a specific layer's mask (`mask_hide` / `mask_reveal`).
 */
export function collectLayerMaskStrokes(
  strokes: readonly BrushStrokeRecord[],
  activeStroke: BrushStrokeRecord | null | undefined,
  layerId: string,
  fallbackLayerId?: string | null,
): BrushStrokeRecord[] {
  const matchesLayer = (stroke: BrushStrokeRecord): boolean => {
    if (stroke.mode !== "mask_hide" && stroke.mode !== "mask_reveal") return false;
    if (stroke.layerId) return stroke.layerId === layerId;
    return Boolean(fallbackLayerId && fallbackLayerId === layerId);
  };
  const result: BrushStrokeRecord[] = [];
  for (const stroke of strokes) {
    if (matchesLayer(stroke)) {
      result.push(stroke);
    }
  }
  if (activeStroke && matchesLayer(activeStroke)) {
    result.push(activeStroke);
  }
  return result;
}

/**
 * Compute per-pixel mask alpha [0..1] (1 = visible, 0 = hidden) for a single layer.
 * Applies chronological `mask_hide` / `mask_reveal` strokes with soft brush falloff
 * and optional inversion.
 */
export function computeLayerMaskAlphaBuffer(
  width: number,
  height: number,
  docW: number,
  docH: number,
  maskStrokes: readonly BrushStrokeRecord[],
  options: LayerMaskDisplayState = DEFAULT_LAYER_MASK_DISPLAY_STATE,
): Float32Array {
  const total = Math.max(0, width * height);
  const alpha = new Float32Array(total);
  alpha.fill(1);
  if (total === 0 || maskStrokes.length === 0) {
    return alpha;
  }

  const scaleX = docW > 0 ? width / docW : 1;
  const scaleY = docH > 0 ? height / docH : 1;
  const minScale = Math.min(scaleX, scaleY);

  for (const stroke of maskStrokes) {
    if (stroke.points.length === 0) continue;
    if (stroke.mode !== "mask_hide" && stroke.mode !== "mask_reveal") continue;

    const radius = Math.max(1, stroke.radiusPx * minScale);
    const radiusSq = radius * radius;
    const opacity = clamp01(stroke.opacity);
    if (opacity <= 0) continue;
    const hardness = clamp01(stroke.hardness);
    const isHide = stroke.mode === "mask_hide";

    // Pre-scale stroke polyline points and compute tight bounding box
    const ptsX = new Float32Array(stroke.points.length);
    const ptsY = new Float32Array(stroke.points.length);
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (let i = 0; i < stroke.points.length; i += 1) {
      const px = stroke.points[i].x * scaleX;
      const py = stroke.points[i].y * scaleY;
      ptsX[i] = px;
      ptsY[i] = py;
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    }

    const x0 = Math.max(0, Math.floor(minX - radius - 1));
    const y0 = Math.max(0, Math.floor(minY - radius - 1));
    const x1 = Math.min(width - 1, Math.ceil(maxX + radius + 1));
    const y1 = Math.min(height - 1, Math.ceil(maxY + radius + 1));
    if (x1 < x0 || y1 < y0) continue;

    const segCount = stroke.points.length - 1;
    const clipSel = stroke.clipSelection ?? null;

    for (let y = y0; y <= y1; y += 1) {
      const cy = y + 0.5;
      const rowOffset = y * width;
      for (let x = x0; x <= x1; x += 1) {
        const cx = x + 0.5;
        if (clipSel && !isInsideSelection(cx, cy, clipSel, scaleX, scaleY)) {
          continue;
        }
        let minDistSq = Number.POSITIVE_INFINITY;
        if (segCount === 0) {
          const dx = cx - ptsX[0];
          const dy = cy - ptsY[0];
          minDistSq = dx * dx + dy * dy;
        } else {
          for (let s = 0; s < segCount; s += 1) {
            const dSq = pointToSegmentDistSq(cx, cy, ptsX[s], ptsY[s], ptsX[s + 1], ptsY[s + 1]);
            if (dSq < minDistSq) minDistSq = dSq;
          }
        }
        if (minDistSq >= radiusSq) continue;

        const falloff = softBrushFalloff(Math.sqrt(minDistSq), radius, hardness);
        const strength = falloff * opacity;
        if (strength <= 0) continue;

        const idx = rowOffset + x;
        const prev = alpha[idx];
        alpha[idx] = isHide ? prev * (1 - strength) : prev + (1 - prev) * strength;
      }
    }
  }

  if (options.inverted) {
    for (let i = 0; i < total; i += 1) {
      alpha[i] = 1 - alpha[i];
    }
  }

  return alpha;
}

/**
 * Non-destructively multiply a single layer's RGBA alpha channel by its computed mask.
 * When `options.disabled` is true or there are no mask strokes, returns a copy untouched.
 */
export function applyLayerMaskStrokesToRgbaBuffer(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  docW: number,
  docH: number,
  maskStrokes: readonly BrushStrokeRecord[],
  options: LayerMaskDisplayState = DEFAULT_LAYER_MASK_DISPLAY_STATE,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  if (options.disabled || maskStrokes.length === 0 || width <= 0 || height <= 0) {
    return out;
  }

  const maskAlpha = computeLayerMaskAlphaBuffer(width, height, docW, docH, maskStrokes, options);
  const pixelCount = Math.min(maskAlpha.length, Math.floor(out.length / 4));
  for (let i = 0; i < pixelCount; i += 1) {
    const aIdx = i * 4 + 3;
    out[aIdx] = Math.round(out[aIdx] * maskAlpha[i]);
  }
  return out;
}

/**
 * Blend a Photoshop-style rubylith translucent red inspection overlay onto hidden mask regions.
 * Visible regions (`maskAlpha === 1`) remain untouched.
 */
export function applyLayerMaskRubylithOverlayToRgbaBuffer(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maskAlpha: Float32Array,
  options: LayerMaskDisplayState = DEFAULT_LAYER_MASK_DISPLAY_STATE,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  if (!options.overlayRubylith || width <= 0 || height <= 0) {
    return out;
  }

  const pixelCount = Math.min(maskAlpha.length, Math.floor(out.length / 4));
  for (let i = 0; i < pixelCount; i += 1) {
    const hidden = 1 - clamp01(maskAlpha[i]);
    if (hidden <= 0.01) continue;
    const blend = 0.48 * hidden;
    const inv = 1 - blend;
    const p = i * 4;
    out[p] = Math.round(out[p] * inv + 224 * blend);
    out[p + 1] = Math.round(out[p + 1] * inv + 58 * blend);
    out[p + 2] = Math.round(out[p + 2] * inv + 58 * blend);
    out[p + 3] = Math.max(out[p + 3], Math.round(255 * blend));
  }
  return out;
}

/**
 * Compute Photoshop-style Alt+Click layer solo toggle.
 * - Entering solo captures every layer's pre-solo `visible` state so previously hidden layers stay hidden on restore.
 * - Switching solo directly to another layer preserves the original pre-solo snapshot.
 * - Toggling solo off restores every layer to its exact captured visibility.
 */
export function computeLayerSoloToggle(
  layers: readonly LayerVisibilityLike[],
  targetLayerId: string,
  currentSolo: LayerSoloSnapshot | null,
): LayerSoloToggleResult {
  const targetExists = layers.some((layer) => layer.id === targetLayerId);
  if (!targetExists) {
    return { nextSolo: currentSolo, visibilityUpdates: [] };
  }

  // Turning off solo on the currently soloed layer -> restore original visibility snapshot
  if (currentSolo && currentSolo.layerId === targetLayerId) {
    const visibilityUpdates: LayerVisibilityUpdate[] = [];
    for (const layer of layers) {
      const desired = currentSolo.previousVisibility[layer.id] ?? true;
      if (layer.visible !== desired) {
        visibilityUpdates.push({ layerId: layer.id, visible: desired });
      }
    }
    return { nextSolo: null, visibilityUpdates };
  }

  // Entering solo or switching solo to another layer -> preserve original snapshot if already soloing
  const previousVisibility: Record<string, boolean> = currentSolo
    ? { ...currentSolo.previousVisibility }
    : {};
  if (!currentSolo) {
    for (const layer of layers) {
      previousVisibility[layer.id] = layer.visible;
    }
  } else {
    for (const layer of layers) {
      if (!(layer.id in previousVisibility)) {
        previousVisibility[layer.id] = layer.visible;
      }
    }
  }

  const visibilityUpdates: LayerVisibilityUpdate[] = [];
  for (const layer of layers) {
    const desired = layer.id === targetLayerId;
    if (layer.visible !== desired) {
      visibilityUpdates.push({ layerId: layer.id, visible: desired });
    }
  }

  return {
    nextSolo: {
      layerId: targetLayerId,
      previousVisibility,
    },
    visibilityUpdates,
  };
}

/**
 * Clamp floating layer context menu coordinates so it never overflows the viewport edges.
 */
export function clampLayerContextMenuPosition(
  clientX: number,
  clientY: number,
  viewportW: number,
  viewportH: number,
  menuW = 216,
  menuH = 290,
  margin = 8,
): { x: number; y: number } {
  const maxX = Math.max(margin, viewportW - menuW - margin);
  const maxY = Math.max(margin, viewportH - menuH - margin);
  return {
    x: Math.max(margin, Math.min(clientX, maxX)),
    y: Math.max(margin, Math.min(clientY, maxY)),
  };
}
