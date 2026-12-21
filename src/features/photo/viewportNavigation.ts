export const MIN_VIEWPORT_ZOOM = 0.1;
export const MAX_VIEWPORT_ZOOM = 8.0;

export const VIEWPORT_ZOOM_PRESETS: readonly number[] = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 4, 8];

export const DEFAULT_SPLIT_RATIO = 0.5;
export const MIN_SPLIT_RATIO = 0.02;
export const MAX_SPLIT_RATIO = 0.98;

const IMAGE_FILE_EXTENSION_RE = /\.(png|jpe?g|webp|gif|bmp|avif|tiff?)$/i;
const PSD_FILE_EXTENSION_RE = /\.psd$/i;

export interface Point2D {
  x: number;
  y: number;
}

export function clampViewportZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  const clamped = Math.max(MIN_VIEWPORT_ZOOM, Math.min(MAX_VIEWPORT_ZOOM, zoom));
  return Number(clamped.toFixed(2));
}

export function computeWheelZoom(currentZoom: number, deltaY: number, ctrlOrMeta: boolean): number {
  if (deltaY === 0 || !Number.isFinite(deltaY)) {
    return clampViewportZoom(currentZoom);
  }
  // Trackpad pinch gestures emit ctrlKey=true with smaller deltaY magnitudes
  const sensitivity = ctrlOrMeta ? 0.008 : 0.0018;
  const clampedDelta = Math.max(-240, Math.min(240, deltaY));
  const factor = Math.exp(-clampedDelta * sensitivity);
  return clampViewportZoom(currentZoom * factor);
}

export function stepViewportZoom(currentZoom: number, direction: "in" | "out"): number {
  const factor = direction === "in" ? 1.25 : 1 / 1.25;
  return clampViewportZoom(currentZoom * factor);
}

export function computeZoomAnchoredPan(
  currentPan: Point2D,
  cursorOffsetFromCenter: Point2D,
  prevZoom: number,
  nextZoom: number,
): Point2D {
  if (prevZoom <= 0 || nextZoom <= 0 || prevZoom === nextZoom) {
    return currentPan;
  }
  const ratio = nextZoom / prevZoom;
  return {
    x: Math.round(cursorOffsetFromCenter.x - (cursorOffsetFromCenter.x - currentPan.x) * ratio),
    y: Math.round(cursorOffsetFromCenter.y - (cursorOffsetFromCenter.y - currentPan.y) * ratio),
  };
}

export function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_SPLIT_RATIO;
  return Math.max(MIN_SPLIT_RATIO, Math.min(MAX_SPLIT_RATIO, Number(ratio.toFixed(4))));
}

export function classifyDroppedFiles(files: readonly File[]): {
  images: File[];
  psds: File[];
} {
  const images: File[] = [];
  const psds: File[] = [];
  for (const file of files) {
    if (PSD_FILE_EXTENSION_RE.test(file.name)) {
      psds.push(file);
    } else if (file.type.startsWith("image/") || IMAGE_FILE_EXTENSION_RE.test(file.name)) {
      images.push(file);
    }
  }
  return { images, psds };
}
