import type { LayerTransformDto } from "../../generated/bindings";

export type CanvasAnchor =
  | "top_left"
  | "top_center"
  | "top_right"
  | "middle_left"
  | "center"
  | "middle_right"
  | "bottom_left"
  | "bottom_center"
  | "bottom_right";

export type CanvasExtensionFillMode = "transparent" | "solid" | "blur_fit";

export type CanvasSizePresetId =
  "youtube_thumb" | "full_hd" | "vertical_9_16" | "instagram_4_5" | "square_1_1" | "x_header";

export interface CanvasSizePreset {
  readonly id: CanvasSizePresetId;
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly aspectLabel: string;
}

export interface CanvasAnchorCellMeta {
  readonly id: CanvasAnchor;
  readonly label: string;
  readonly col: 0 | 1 | 2;
  readonly row: 0 | 1 | 2;
}

export interface CanvasFillModeOption {
  readonly id: CanvasExtensionFillMode;
  readonly label: string;
  readonly description: string;
}

export interface CanvasExtensionFillConfig {
  readonly mode: CanvasExtensionFillMode;
  readonly fillHex: string;
  readonly blurRadiusPx: number;
}

export interface CanvasResizePlanInput {
  readonly currentWidth: number;
  readonly currentHeight: number;
  readonly targetWidth: number;
  readonly targetHeight: number;
  readonly anchor: CanvasAnchor;
  readonly relativeMode?: boolean;
  readonly deltaW?: number;
  readonly deltaH?: number;
  readonly fillMode: CanvasExtensionFillMode;
  readonly fillHex?: string;
}

export interface NormalizedPreviewBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface CanvasResizePlan {
  readonly currentWidth: number;
  readonly currentHeight: number;
  readonly targetWidth: number;
  readonly targetHeight: number;
  readonly deltaWidth: number;
  readonly deltaHeight: number;
  readonly anchor: CanvasAnchor;
  readonly relativeMode: boolean;
  readonly fillMode: CanvasExtensionFillMode;
  readonly fillHex: string;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly willCropWidth: boolean;
  readonly willCropHeight: boolean;
  readonly willCrop: boolean;
  readonly willExpandWidth: boolean;
  readonly willExpandHeight: boolean;
  readonly willExpand: boolean;
  readonly isUnchanged: boolean;
  readonly oldBox: NormalizedPreviewBox;
  readonly newBox: NormalizedPreviewBox;
}

export interface AnchorGridArrowState {
  readonly id: CanvasAnchor;
  readonly label: string;
  readonly col: 0 | 1 | 2;
  readonly row: 0 | 1 | 2;
  readonly isAnchor: boolean;
  readonly dx: -1 | 0 | 1;
  readonly dy: -1 | 0 | 1;
  readonly kind: "anchor" | "expand" | "shrink" | "none";
}

export const MIN_CANVAS_SIZE_PX = 64;
export const MAX_CANVAS_SIZE_PX = 8192;
export const DEFAULT_CANVAS_FILL_HEX = "#141518";
export const DEFAULT_BLUR_FIT_RADIUS_PX = 28;

export const PHOTO_CANVAS_SIZE_PRESETS: readonly CanvasSizePreset[] = [
  {
    id: "youtube_thumb",
    label: "YouTube サムネ",
    width: 1280,
    height: 720,
    aspectLabel: "16:9",
  },
  {
    id: "full_hd",
    label: "フルHD 横型",
    width: 1920,
    height: 1080,
    aspectLabel: "16:9",
  },
  {
    id: "vertical_9_16",
    label: "縦型 Shorts / Reels",
    width: 1080,
    height: 1920,
    aspectLabel: "9:16",
  },
  {
    id: "instagram_4_5",
    label: "Instagram 4:5",
    width: 1080,
    height: 1350,
    aspectLabel: "4:5",
  },
  {
    id: "square_1_1",
    label: "正方形 1:1",
    width: 1080,
    height: 1080,
    aspectLabel: "1:1",
  },
  {
    id: "x_header",
    label: "X ヘッダー",
    width: 1500,
    height: 500,
    aspectLabel: "3:1",
  },
] as const;

export const CANVAS_ANCHOR_GRID: readonly CanvasAnchorCellMeta[] = [
  { id: "top_left", label: "左上", col: 0, row: 0 },
  { id: "top_center", label: "上中央", col: 1, row: 0 },
  { id: "top_right", label: "右上", col: 2, row: 0 },
  { id: "middle_left", label: "左中央", col: 0, row: 1 },
  { id: "center", label: "中央", col: 1, row: 1 },
  { id: "middle_right", label: "右中央", col: 2, row: 1 },
  { id: "bottom_left", label: "左下", col: 0, row: 2 },
  { id: "bottom_center", label: "下中央", col: 1, row: 2 },
  { id: "bottom_right", label: "右下", col: 2, row: 2 },
] as const;

export const CANVAS_FILL_MODE_OPTIONS: readonly CanvasFillModeOption[] = [
  {
    id: "transparent",
    label: "透過",
    description: "余白を透明のまま拡張",
  },
  {
    id: "solid",
    label: "単色塗り",
    description: "指定色で余白を塗りつぶし",
  },
  {
    id: "blur_fit",
    label: "ぼかし背景埋め",
    description: "元画像を拡大ぼかしで背景埋め",
  },
] as const;

export const CANVAS_SOLID_QUICK_SWATCHES: readonly string[] = [
  "#141518",
  "#FFFFFF",
  "#000000",
  "#1E293B",
  "#F8FAFC",
] as const;

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

export function clampCanvasDimension(value: number, fallback = 1080): number {
  const safe = Number.isFinite(value) ? Math.round(value) : Math.round(fallback);
  return Math.max(MIN_CANVAS_SIZE_PX, Math.min(MAX_CANVAS_SIZE_PX, safe));
}

export function normalizeCanvasFillHex(
  raw: string | null | undefined,
  fallback = DEFAULT_CANVAS_FILL_HEX,
): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (HEX_COLOR_RE.test(trimmed)) {
    return trimmed.toUpperCase();
  }
  const expandedShort = /^#([0-9A-Fa-f]{3})$/.exec(trimmed);
  if (expandedShort) {
    const [r, g, b] = expandedShort[1].split("");
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return HEX_COLOR_RE.test(fallback) ? fallback.toUpperCase() : DEFAULT_CANVAS_FILL_HEX;
}

export function getCanvasAnchorMeta(anchor: CanvasAnchor): CanvasAnchorCellMeta {
  return CANVAS_ANCHOR_GRID.find((item) => item.id === anchor) ?? CANVAS_ANCHOR_GRID[4];
}

export function getCanvasAnchorFactors(anchor: CanvasAnchor): { ax: 0 | 0.5 | 1; ay: 0 | 0.5 | 1 } {
  const meta = getCanvasAnchorMeta(anchor);
  const ax: 0 | 0.5 | 1 = meta.col === 0 ? 0 : meta.col === 1 ? 0.5 : 1;
  const ay: 0 | 0.5 | 1 = meta.row === 0 ? 0 : meta.row === 1 ? 0.5 : 1;
  return { ax, ay };
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x || 1;
}

export function formatCanvasAspectRatio(width: number, height: number): string {
  const w = clampCanvasDimension(width, 1920);
  const h = clampCanvasDimension(height, 1080);
  const d = gcd(w, h);
  const rw = Math.round(w / d);
  const rh = Math.round(h / d);
  if (rw <= 32 && rh <= 32) {
    return `${rw}:${rh}`;
  }
  return `${(w / h).toFixed(2)}:1`;
}

export function findMatchingCanvasSizePreset(
  width: number,
  height: number,
): CanvasSizePreset | null {
  return (
    PHOTO_CANVAS_SIZE_PRESETS.find(
      (preset) => preset.width === Math.round(width) && preset.height === Math.round(height),
    ) ?? null
  );
}

export function computeCanvasResizePlan(input: CanvasResizePlanInput): CanvasResizePlan {
  const currentWidth = clampCanvasDimension(input.currentWidth, 1920);
  const currentHeight = clampCanvasDimension(input.currentHeight, 1080);
  const relativeMode = Boolean(input.relativeMode);

  const rawTargetWidth = relativeMode
    ? currentWidth + (Number.isFinite(input.deltaW) ? Math.round(input.deltaW ?? 0) : 0)
    : input.targetWidth;
  const rawTargetHeight = relativeMode
    ? currentHeight + (Number.isFinite(input.deltaH) ? Math.round(input.deltaH ?? 0) : 0)
    : input.targetHeight;

  const targetWidth = clampCanvasDimension(rawTargetWidth, currentWidth);
  const targetHeight = clampCanvasDimension(rawTargetHeight, currentHeight);

  const deltaWidth = targetWidth - currentWidth;
  const deltaHeight = targetHeight - currentHeight;

  const { ax, ay } = getCanvasAnchorFactors(input.anchor);
  const offsetX = Math.round(deltaWidth * ax) || 0;
  const offsetY = Math.round(deltaHeight * ay) || 0;

  const willCropWidth = targetWidth < currentWidth;
  const willCropHeight = targetHeight < currentHeight;
  const willCrop = willCropWidth || willCropHeight;
  const willExpandWidth = targetWidth > currentWidth;
  const willExpandHeight = targetHeight > currentHeight;
  const willExpand = willExpandWidth || willExpandHeight;
  const isUnchanged = deltaWidth === 0 && deltaHeight === 0;

  // Compute normalized before/after preview bounds inside a unified [0, 1] x [0, 1] frame
  const oldX = offsetX;
  const oldY = offsetY;
  const minX = Math.min(0, oldX);
  const minY = Math.min(0, oldY);
  const maxX = Math.max(targetWidth, oldX + currentWidth);
  const maxY = Math.max(targetHeight, oldY + currentHeight);
  const unionW = Math.max(1, maxX - minX);
  const unionH = Math.max(1, maxY - minY);
  const scale = 1 / Math.max(unionW, unionH);
  const padX = (1 - unionW * scale) / 2;
  const padY = (1 - unionH * scale) / 2;

  const round4 = (n: number) => Math.round(n * 10000) / 10000;

  const oldBox: NormalizedPreviewBox = {
    x: round4(padX + (oldX - minX) * scale),
    y: round4(padY + (oldY - minY) * scale),
    width: round4(currentWidth * scale),
    height: round4(currentHeight * scale),
  };

  const newBox: NormalizedPreviewBox = {
    x: round4(padX + (0 - minX) * scale),
    y: round4(padY + (0 - minY) * scale),
    width: round4(targetWidth * scale),
    height: round4(targetHeight * scale),
  };

  return {
    currentWidth,
    currentHeight,
    targetWidth,
    targetHeight,
    deltaWidth,
    deltaHeight,
    anchor: input.anchor,
    relativeMode,
    fillMode: input.fillMode,
    fillHex: normalizeCanvasFillHex(input.fillHex),
    offsetX,
    offsetY,
    willCropWidth,
    willCropHeight,
    willCrop,
    willExpandWidth,
    willExpandHeight,
    willExpand,
    isUnchanged,
    oldBox,
    newBox,
  };
}

export function computeAnchorGridDirectionArrows(
  anchor: CanvasAnchor,
  deltaWidth: number,
  deltaHeight: number,
): readonly AnchorGridArrowState[] {
  const active = getCanvasAnchorMeta(anchor);

  return CANVAS_ANCHOR_GRID.map((cell) => {
    const isAnchor = cell.id === active.id;
    if (isAnchor) {
      return {
        ...cell,
        isAnchor: true,
        dx: 0,
        dy: 0,
        kind: "anchor",
      };
    }

    const dc = cell.col - active.col;
    const dr = cell.row - active.row;
    const isAdjacent = Math.abs(dc) <= 1 && Math.abs(dr) <= 1;
    if (!isAdjacent) {
      return {
        ...cell,
        isAnchor: false,
        dx: 0,
        dy: 0,
        kind: "none",
      };
    }

    const dirX: -1 | 0 | 1 =
      dc === 0 || deltaWidth === 0 ? 0 : deltaWidth > 0 ? (dc > 0 ? 1 : -1) : dc > 0 ? -1 : 1;
    const dirY: -1 | 0 | 1 =
      dr === 0 || deltaHeight === 0 ? 0 : deltaHeight > 0 ? (dr > 0 ? 1 : -1) : dr > 0 ? -1 : 1;

    if (dirX === 0 && dirY === 0) {
      return {
        ...cell,
        isAnchor: false,
        dx: 0,
        dy: 0,
        kind: "none",
      };
    }

    const expandingAxis = (dc !== 0 && deltaWidth > 0) || (dr !== 0 && deltaHeight > 0);
    const shrinkingAxis = (dc !== 0 && deltaWidth < 0) || (dr !== 0 && deltaHeight < 0);
    const kind: "expand" | "shrink" =
      shrinkingAxis && !expandingAxis ? "shrink" : expandingAxis ? "expand" : "shrink";

    return {
      ...cell,
      isAnchor: false,
      dx: dirX,
      dy: dirY,
      kind,
    };
  });
}

export function computeShiftedLayerTransform(
  current: LayerTransformDto | null | undefined,
  offsetX: number,
  offsetY: number,
): LayerTransformDto {
  const nextOffsetX = Math.round(((current?.offsetX ?? 0) + offsetX) * 100) / 100 || 0;
  const nextOffsetY = Math.round(((current?.offsetY ?? 0) + offsetY) * 100) / 100 || 0;
  return {
    offsetX: nextOffsetX,
    offsetY: nextOffsetY,
    scaleX: current?.scaleX ?? 1,
    scaleY: current?.scaleY ?? 1,
    rotationDeg: current?.rotationDeg ?? 0,
    flipX: current?.flipX ?? false,
    flipY: current?.flipY ?? false,
  };
}

export const CANVAS_SCALE_SHORTCUTS: readonly number[] = [50, 150, 200] as const;

export const CUSTOM_CANVAS_PRESETS_STORAGE_KEY = "shitateya.photo.canvasCustomPresets.v1";

export interface CustomCanvasSizePreset {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly aspectLabel: string;
  readonly isCustom: true;
}

export interface CanvasPresetStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

let memoryCustomCanvasPresets: CustomCanvasSizePreset[] = [];

function resolveCanvasPresetStorage(
  explicit?: CanvasPresetStorageLike | null,
): CanvasPresetStorageLike | null {
  if (explicit !== undefined) return explicit;
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to memory
  }
  return null;
}

export function computeScaledCanvasDimensions(
  baseWidth: number,
  baseHeight: number,
  scalePercent: number,
): { width: number; height: number; clamped: boolean } {
  const safeBaseW = clampCanvasDimension(baseWidth, 1920);
  const safeBaseH = clampCanvasDimension(baseHeight, 1080);
  const safePct = Number.isFinite(scalePercent) && scalePercent > 0 ? scalePercent : 100;
  const rawW = Math.round((safeBaseW * safePct) / 100);
  const rawH = Math.round((safeBaseH * safePct) / 100);
  const width = clampCanvasDimension(rawW, safeBaseW);
  const height = clampCanvasDimension(rawH, safeBaseH);
  return { width, height, clamped: width !== rawW || height !== rawH };
}

export function loadCustomCanvasPresets(
  storage?: CanvasPresetStorageLike | null,
): CustomCanvasSizePreset[] {
  const target = resolveCanvasPresetStorage(storage);
  if (!target) {
    return memoryCustomCanvasPresets.map((item) => ({ ...item }));
  }
  try {
    const raw = target.getItem(CUSTOM_CANVAS_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed &&
          typeof parsed === "object" &&
          Array.isArray((parsed as { presets?: unknown }).presets)
        ? (parsed as { presets: unknown[] }).presets
        : null;
    if (!rawList) return [];
    const seen = new Set<string>();
    const restored: CustomCanvasSizePreset[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const id = typeof obj.id === "string" ? obj.id.trim() : "";
      const label = typeof obj.label === "string" ? obj.label.trim() : "";
      const width = typeof obj.width === "number" ? Math.round(obj.width) : Number.NaN;
      const height = typeof obj.height === "number" ? Math.round(obj.height) : Number.NaN;
      if (
        !id ||
        !label ||
        !Number.isFinite(width) ||
        !Number.isFinite(height) ||
        width < MIN_CANVAS_SIZE_PX ||
        width > MAX_CANVAS_SIZE_PX ||
        height < MIN_CANVAS_SIZE_PX ||
        height > MAX_CANVAS_SIZE_PX ||
        seen.has(id)
      ) {
        continue;
      }
      seen.add(id);
      restored.push({
        id,
        label,
        width,
        height,
        aspectLabel: formatCanvasAspectRatio(width, height),
        isCustom: true,
      });
    }
    return restored;
  } catch {
    return [];
  }
}

export function saveCustomCanvasPresets(
  presets: readonly CustomCanvasSizePreset[],
  storage?: CanvasPresetStorageLike | null,
): void {
  memoryCustomCanvasPresets = presets.map((item) => ({ ...item }));
  const target = resolveCanvasPresetStorage(storage);
  if (!target) return;
  try {
    target.setItem(CUSTOM_CANVAS_PRESETS_STORAGE_KEY, JSON.stringify({ version: 1, presets }));
  } catch {
    // Ignore storage quota or restricted-mode errors
  }
}

export function clearCustomCanvasPresets(storage?: CanvasPresetStorageLike | null): void {
  memoryCustomCanvasPresets = [];
  const target = resolveCanvasPresetStorage(storage);
  if (!target?.removeItem) return;
  try {
    target.removeItem(CUSTOM_CANVAS_PRESETS_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export type CreateCustomCanvasPresetResult =
  | { ok: true; preset: CustomCanvasSizePreset; nextPresets: CustomCanvasSizePreset[] }
  | { ok: false; error: string };

export function validateAndCreateCustomCanvasPreset(
  rawLabel: string,
  rawWidth: number,
  rawHeight: number,
  existingCustom: readonly CustomCanvasSizePreset[],
): CreateCustomCanvasPresetResult {
  const label = rawLabel.trim();
  if (label.length === 0) {
    return { ok: false, error: "プリセット名を入力してください。" };
  }
  if (!Number.isFinite(rawWidth) || !Number.isFinite(rawHeight)) {
    return { ok: false, error: "幅と高さには有効な数値を入力してください。" };
  }
  const width = Math.round(rawWidth);
  const height = Math.round(rawHeight);
  if (
    width < MIN_CANVAS_SIZE_PX ||
    width > MAX_CANVAS_SIZE_PX ||
    height < MIN_CANVAS_SIZE_PX ||
    height > MAX_CANVAS_SIZE_PX
  ) {
    return {
      ok: false,
      error: `幅・高さは ${MIN_CANVAS_SIZE_PX}px〜${MAX_CANVAS_SIZE_PX}px の範囲で指定してください。`,
    };
  }
  const normalized = label.toLowerCase();
  const isDuplicate =
    PHOTO_CANVAS_SIZE_PRESETS.some((p) => p.label.trim().toLowerCase() === normalized) ||
    existingCustom.some((p) => p.label.trim().toLowerCase() === normalized);
  if (isDuplicate) {
    return { ok: false, error: `「${label}」はすでに登録されています。` };
  }
  const existingIds = new Set(existingCustom.map((p) => p.id));
  let idx = 1;
  let id = `custom_${width}x${height}`;
  while (existingIds.has(id)) {
    idx += 1;
    id = `custom_${width}x${height}_${idx}`;
  }
  const preset: CustomCanvasSizePreset = {
    id,
    label,
    width,
    height,
    aspectLabel: formatCanvasAspectRatio(width, height),
    isCustom: true,
  };
  return {
    ok: true,
    preset,
    nextPresets: [...existingCustom, preset],
  };
}

export function removeCustomCanvasPreset(
  existingCustom: readonly CustomCanvasSizePreset[],
  presetId: string,
): CustomCanvasSizePreset[] {
  if (PHOTO_CANVAS_SIZE_PRESETS.some((p) => (p.id as string) === presetId)) {
    return [...existingCustom];
  }
  return existingCustom.filter((p) => p.id !== presetId);
}
