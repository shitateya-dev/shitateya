import type { CropRectDto } from "../../generated/bindings";

export type CropHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "move";

export interface CropBox {
  x: number;
  y: number;
  width: number;
  height: number;
  rotationDeg: number;
}

export const MIN_CROP_SIZE = 16;

export function clampCropBox(
  box: CropBox,
  canvasWidth: number,
  canvasHeight: number,
  minSize = MIN_CROP_SIZE,
): CropBox {
  const safeCanvasW = Math.max(1, Math.round(canvasWidth));
  const safeCanvasH = Math.max(1, Math.round(canvasHeight));
  const effMinW = Math.min(minSize, safeCanvasW);
  const effMinH = Math.min(minSize, safeCanvasH);

  const width = Math.max(effMinW, Math.min(safeCanvasW, Math.round(box.width)));
  const height = Math.max(effMinH, Math.min(safeCanvasH, Math.round(box.height)));
  const x = Math.max(0, Math.min(safeCanvasW - width, Math.round(box.x)));
  const y = Math.max(0, Math.min(safeCanvasH - height, Math.round(box.y)));

  return {
    x,
    y,
    width,
    height,
    rotationDeg: box.rotationDeg ?? 0,
  };
}

export function createInitialCropBox(
  canvasWidth: number,
  canvasHeight: number,
  existingCrop?: CropRectDto | null,
): CropBox {
  if (existingCrop) {
    return clampCropBox(
      {
        x: existingCrop.x,
        y: existingCrop.y,
        width: existingCrop.width,
        height: existingCrop.height,
        rotationDeg: existingCrop.rotationDeg ?? 0,
      },
      canvasWidth,
      canvasHeight,
    );
  }
  return clampCropBox(
    {
      x: Math.round(canvasWidth * 0.08),
      y: Math.round(canvasHeight * 0.08),
      width: Math.round(canvasWidth * 0.84),
      height: Math.round(canvasHeight * 0.84),
      rotationDeg: 0,
    },
    canvasWidth,
    canvasHeight,
  );
}

export function resizeCropBoxByHandle(
  startBox: CropBox,
  handle: CropHandle,
  deltaDocX: number,
  deltaDocY: number,
  canvasWidth: number,
  canvasHeight: number,
  minSize = MIN_CROP_SIZE,
): CropBox {
  const safeCanvasW = Math.max(1, Math.round(canvasWidth));
  const safeCanvasH = Math.max(1, Math.round(canvasHeight));
  const effMinW = Math.min(minSize, safeCanvasW);
  const effMinH = Math.min(minSize, safeCanvasH);

  if (handle === "move") {
    const nextX = Math.max(
      0,
      Math.min(safeCanvasW - startBox.width, Math.round(startBox.x + deltaDocX)),
    );
    const nextY = Math.max(
      0,
      Math.min(safeCanvasH - startBox.height, Math.round(startBox.y + deltaDocY)),
    );
    return {
      ...startBox,
      x: nextX,
      y: nextY,
    };
  }

  let left = startBox.x;
  let right = startBox.x + startBox.width;
  let top = startBox.y;
  let bottom = startBox.y + startBox.height;

  const movesLeft = handle === "w" || handle === "nw" || handle === "sw";
  const movesRight = handle === "e" || handle === "ne" || handle === "se";
  const movesTop = handle === "n" || handle === "nw" || handle === "ne";
  const movesBottom = handle === "s" || handle === "sw" || handle === "se";

  if (movesLeft) {
    left = Math.max(0, Math.min(right - effMinW, Math.round(startBox.x + deltaDocX)));
  }
  if (movesRight) {
    right = Math.min(
      safeCanvasW,
      Math.max(left + effMinW, Math.round(startBox.x + startBox.width + deltaDocX)),
    );
  }
  if (movesTop) {
    top = Math.max(0, Math.min(bottom - effMinH, Math.round(startBox.y + deltaDocY)));
  }
  if (movesBottom) {
    bottom = Math.min(
      safeCanvasH,
      Math.max(top + effMinH, Math.round(startBox.y + startBox.height + deltaDocY)),
    );
  }

  return clampCropBox(
    {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
      rotationDeg: startBox.rotationDeg,
    },
    safeCanvasW,
    safeCanvasH,
    minSize,
  );
}

// Lightweight synchronization channel so PhotoOptionBar and PhotoViewport share the live crop draft
let activeDraftCrop: CropBox | null = null;
const draftListeners = new Set<(draft: CropBox | null) => void>();

export function getActiveDraftCrop(): CropBox | null {
  return activeDraftCrop;
}

export function setActiveDraftCrop(next: CropBox | null): void {
  activeDraftCrop = next;
  for (const listener of draftListeners) {
    listener(next);
  }
}

export function subscribeActiveDraftCrop(listener: (draft: CropBox | null) => void): () => void {
  draftListeners.add(listener);
  return () => {
    draftListeners.delete(listener);
  };
}
