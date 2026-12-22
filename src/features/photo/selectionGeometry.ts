export type SelectionShape = "rect" | "ellipse";

export interface SelectionRegion {
  shape: SelectionShape;
  x: number;
  y: number;
  width: number;
  height: number;
  featherPx: number;
}

export interface SampledPixelColor {
  x: number;
  y: number;
  r: number;
  g: number;
  b: number;
  a: number;
  hex: string;
}

export type BrushStrokeMode = "brush" | "mask_hide" | "mask_reveal";

export interface BrushStrokePoint {
  x: number;
  y: number;
}

export interface BrushStrokeRecord {
  id: string;
  mode: BrushStrokeMode;
  colorHex: string;
  radiusPx: number;
  opacity: number;
  hardness: number;
  points: BrushStrokePoint[];
  clipSelection: SelectionRegion | null;
  layerId?: string;
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function rgbaToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => clampByte(n).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

export function hexToRgba(hex: string): [number, number, number] {
  const cleaned = hex.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return [
      Number.parseInt(cleaned.slice(0, 2), 16),
      Number.parseInt(cleaned.slice(2, 4), 16),
      Number.parseInt(cleaned.slice(4, 6), 16),
    ];
  }
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return [
      Number.parseInt(cleaned[0] + cleaned[0], 16),
      Number.parseInt(cleaned[1] + cleaned[1], 16),
      Number.parseInt(cleaned[2] + cleaned[2], 16),
    ];
  }
  return [230, 232, 236];
}

export function createSampledColor(
  x: number,
  y: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): SampledPixelColor {
  const cr = clampByte(r);
  const cg = clampByte(g);
  const cb = clampByte(b);
  const ca = clampByte(a);
  return {
    x: Math.max(0, Math.round(x)),
    y: Math.max(0, Math.round(y)),
    r: cr,
    g: cg,
    b: cb,
    a: ca,
    hex: rgbaToHex(cr, cg, cb),
  };
}

export function clampFeatherPx(featherPx: number): number {
  if (!Number.isFinite(featherPx)) return 0;
  return Math.max(0, Math.min(100, Math.round(featherPx)));
}

export function computeSelectionFromDrag(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  canvasWidth: number,
  canvasHeight: number,
  shape: SelectionShape,
  featherPx: number,
  lockSquare = false,
): SelectionRegion | null {
  const safeW = Math.max(1, Math.round(canvasWidth));
  const safeH = Math.max(1, Math.round(canvasHeight));
  const sx = Math.max(0, Math.min(safeW, startX));
  const sy = Math.max(0, Math.min(safeH, startY));
  let ex = Math.max(0, Math.min(safeW, currentX));
  let ey = Math.max(0, Math.min(safeH, currentY));

  if (lockSquare) {
    const dx = ex - sx;
    const dy = ey - sy;
    const side = Math.min(Math.abs(dx), Math.abs(dy));
    ex = sx + (dx >= 0 ? side : -side);
    ey = sy + (dy >= 0 ? side : -side);
  }

  const x = Math.round(Math.min(sx, ex));
  const y = Math.round(Math.min(sy, ey));
  const width = Math.round(Math.abs(ex - sx));
  const height = Math.round(Math.abs(ey - sy));

  if (width < 2 || height < 2) {
    return null;
  }

  return {
    shape,
    x: Math.max(0, Math.min(safeW - 2, x)),
    y: Math.max(0, Math.min(safeH - 2, y)),
    width: Math.min(safeW - x, width),
    height: Math.min(safeH - y, height),
    featherPx: clampFeatherPx(featherPx),
  };
}

export function isPointInSelection(
  px: number,
  py: number,
  selection: SelectionRegion | null,
): boolean {
  if (!selection) return true;
  if (selection.shape === "rect") {
    return (
      px >= selection.x &&
      px <= selection.x + selection.width &&
      py >= selection.y &&
      py <= selection.y + selection.height
    );
  }
  const rx = selection.width / 2;
  const ry = selection.height / 2;
  if (rx <= 0 || ry <= 0) return false;
  const cx = selection.x + rx;
  const cy = selection.y + ry;
  const nx = (px - cx) / rx;
  const ny = (py - cy) / ry;
  return nx * nx + ny * ny <= 1;
}

export function clampBrushSettings(
  radiusPx: number,
  opacity: number,
  hardness: number,
): { radiusPx: number; opacity: number; hardness: number } {
  return {
    radiusPx: Math.max(1, Math.min(200, Math.round(Number.isFinite(radiusPx) ? radiusPx : 24))),
    opacity: Number(
      Math.max(0.01, Math.min(1, Number.isFinite(opacity) ? opacity : 0.85)).toFixed(2),
    ),
    hardness: Number(
      Math.max(0, Math.min(1, Number.isFinite(hardness) ? hardness : 0.65)).toFixed(2),
    ),
  };
}
