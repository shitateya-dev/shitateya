/**
 * 部位別セマンティック色見本パレット・隙間閉じバケツ塗り・未着色（塗り残し）検査・
 * 承認済み話/カット固有色保護のための純粋ドメイン計算エンジン。
 *
 * 外部 UI / DOM / I/O に一切依存しない決定論的な実画素計算のみを提供する。
 */

import { hexToRgb, normalizeSwatchHex } from "./colorSwatchesEngine";

export const SEMANTIC_GAP_CLOSE_MIN = 0;
export const SEMANTIC_GAP_CLOSE_MAX = 12;
export const SEMANTIC_GAP_CLOSE_DEFAULT = 3;

export const SEMANTIC_EXPAND_PX_MIN = 0;
export const SEMANTIC_EXPAND_PX_MAX = 2;
export const SEMANTIC_EXPAND_PX_DEFAULT = 1;

export const SEMANTIC_LINE_THRESHOLD_MIN = 32;
export const SEMANTIC_LINE_THRESHOLD_MAX = 240;
export const SEMANTIC_LINE_THRESHOLD_DEFAULT = 160;

export const SEMANTIC_MIN_UNPAINTED_AREA_DEFAULT = 4;

export type LayerApprovalStatus = "editing" | "approved";

export type LineDetectionMode = "line_art" | "color_tolerance";

export interface SemanticSettingReference {
  readonly docTitle: string;
  readonly revisionLabel: string;
  readonly syncedAt: string;
}

export interface SemanticColorSwatch {
  readonly colorId: string;
  readonly group: string;
  readonly part: string;
  readonly hex: string;
  readonly alpha: number;
  readonly settingRef: SemanticSettingReference | null;
}

export interface SemanticPaletteState {
  readonly swatches: readonly SemanticColorSwatch[];
  readonly activeColorId: string;
  readonly settingDocTitle: string | null;
  readonly settingRevision: string | null;
}

export interface SemanticPixelBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SemanticPaintRegion {
  readonly regionId: string;
  readonly colorId: string;
  readonly seedX: number;
  readonly seedY: number;
  readonly gapClosePx: number;
  readonly expandPx: number;
  readonly pixelCount: number;
  readonly bounds: SemanticPixelBounds;
  /** 可逆ランレングス符号化: [start0, len0, start1, len1, ...] */
  readonly maskRle: readonly number[];
}

export interface SemanticExcludedRegion {
  readonly candidateId: string;
  readonly bounds: SemanticPixelBounds;
  readonly centroidX: number;
  readonly centroidY: number;
  readonly pixelCount: number;
  readonly reason: string;
  readonly maskRle: readonly number[];
}

export interface CutColorOverride {
  readonly hex: string;
  readonly label: string;
}

export interface SemanticPaintLayerMap {
  readonly layerId: string;
  readonly width: number;
  readonly height: number;
  readonly enabled: boolean;
  readonly showBeforeOriginal: boolean;
  readonly approvalStatus: LayerApprovalStatus;
  readonly frozenColorHexById: Readonly<Record<string, string>>;
  readonly cutColorOverrides: Readonly<Record<string, CutColorOverride>>;
  readonly regions: readonly SemanticPaintRegion[];
  readonly excludedRegions: readonly SemanticExcludedRegion[];
}

export interface SemanticPaintProjectState {
  readonly palette: SemanticPaletteState;
  readonly layers: Readonly<Record<string, SemanticPaintLayerMap>>;
  readonly gapClosePx: number;
  readonly expandPx: number;
  readonly lineThreshold: number;
  readonly preserveLineArt: boolean;
}

export interface GapClosingFloodFillOptions {
  readonly gapClosePx?: number;
  readonly expandPx?: number;
  readonly lineThreshold?: number;
  readonly lineDetectionMode?: LineDetectionMode;
  readonly colorTolerance?: number;
}

export interface GapClosingFloodFillResult {
  readonly mask: Uint8Array;
  readonly maskRle: readonly number[];
  readonly pixelCount: number;
  readonly bounds: SemanticPixelBounds;
  readonly touchedCanvasBorder: boolean;
}

export interface DetectUnpaintedOptions {
  readonly gapClosePx?: number;
  readonly lineThreshold?: number;
  readonly minAreaPx?: number;
  readonly ignoreCanvasBorderExterior?: boolean;
}

export interface UnpaintedCandidate {
  readonly candidateId: string;
  readonly bounds: SemanticPixelBounds;
  readonly centroidX: number;
  readonly centroidY: number;
  readonly seedX: number;
  readonly seedY: number;
  readonly pixelCount: number;
  readonly maskRle: readonly number[];
}

export interface SwatchUsageSummary {
  readonly colorId: string;
  readonly layerIds: readonly string[];
  readonly regionCount: number;
  readonly pixelCount: number;
}

export function clampSemanticInt(
  value: number,
  min: number,
  max: number,
  fallback: number,
): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function clampSemanticAlpha(value: number, fallback = 1): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

export function createDefaultSemanticPalette(): SemanticPaletteState {
  return {
    swatches: [
      {
        colorId: "sem_hero_clothes",
        group: "主人公",
        part: "服",
        hex: "#3B82F6",
        alpha: 1,
        settingRef: null,
      },
      {
        colorId: "sem_hero_skin",
        group: "主人公",
        part: "肌",
        hex: "#F6D5B8",
        alpha: 1,
        settingRef: null,
      },
      {
        colorId: "sem_hero_hair",
        group: "主人公",
        part: "髪",
        hex: "#2B3242",
        alpha: 1,
        settingRef: null,
      },
      {
        colorId: "sem_other_clothes",
        group: "別キャラ",
        part: "服",
        hex: "#3B82F6",
        alpha: 1,
        settingRef: null,
      },
      {
        colorId: "sem_bg_wall",
        group: "背景",
        part: "壁",
        hex: "#3B82F6",
        alpha: 1,
        settingRef: null,
      },
    ],
    activeColorId: "sem_hero_clothes",
    settingDocTitle: null,
    settingRevision: null,
  };
}

export function createDefaultSemanticPaintProjectState(): SemanticPaintProjectState {
  return {
    palette: createDefaultSemanticPalette(),
    layers: {},
    gapClosePx: SEMANTIC_GAP_CLOSE_DEFAULT,
    expandPx: SEMANTIC_EXPAND_PX_DEFAULT,
    lineThreshold: SEMANTIC_LINE_THRESHOLD_DEFAULT,
    preserveLineArt: true,
  };
}

export function createEmptySemanticPaintLayerMap(
  layerId: string,
  width: number,
  height: number,
): SemanticPaintLayerMap {
  return {
    layerId,
    width: Math.max(1, Math.floor(width)),
    height: Math.max(1, Math.floor(height)),
    enabled: true,
    showBeforeOriginal: false,
    approvalStatus: "editing",
    frozenColorHexById: {},
    cutColorOverrides: {},
    regions: [],
    excludedRegions: [],
  };
}

export function hasActiveSemanticPaintForLayer(
  layerMap: SemanticPaintLayerMap | null | undefined,
): boolean {
  if (!layerMap) return false;
  return layerMap.enabled && !layerMap.showBeforeOriginal && layerMap.regions.length > 0;
}

export function hasActiveSemanticPaintInProject(
  projectState: SemanticPaintProjectState | null | undefined,
): boolean {
  if (!projectState) return false;
  for (const layerMap of Object.values(projectState.layers)) {
    if (hasActiveSemanticPaintForLayer(layerMap)) return true;
  }
  return false;
}

export function encodeMaskToRle(mask: Uint8Array): number[] {
  const rle: number[] = [];
  const n = mask.length;
  let i = 0;
  while (i < n) {
    if (mask[i] === 0) {
      i += 1;
      continue;
    }
    const start = i;
    while (i < n && mask[i] !== 0) {
      i += 1;
    }
    rle.push(start, i - start);
  }
  return rle;
}

export function decodeRleToMask(rle: readonly number[], totalPixels: number): Uint8Array {
  const mask = new Uint8Array(Math.max(0, totalPixels));
  for (let i = 0; i + 1 < rle.length; i += 2) {
    const start = Math.max(0, Math.floor(rle[i]));
    const len = Math.max(0, Math.floor(rle[i + 1]));
    const end = Math.min(totalPixels, start + len);
    for (let p = start; p < end; p += 1) {
      mask[p] = 1;
    }
  }
  return mask;
}

export function paintRleIntoMask(targetMask: Uint8Array, rle: readonly number[], value = 1): void {
  const total = targetMask.length;
  for (let i = 0; i + 1 < rle.length; i += 2) {
    const start = Math.max(0, Math.floor(rle[i]));
    const len = Math.max(0, Math.floor(rle[i + 1]));
    const end = Math.min(total, start + len);
    for (let p = start; p < end; p += 1) {
      targetMask[p] = value;
    }
  }
}

/**
 * 対象レイヤー（カット）における指定 `colorId` の実効色を解決する。
 *
 * 優先順位:
 * 1. カット固有の上書き色（回想用・特殊照明用など）
 * 2. 承認済み（固定）レイヤーの承認時点スナップショット色
 * 3. パレット正本の最新色見本
 */
export function resolveEffectiveSwatchColorForLayer(
  palette: SemanticPaletteState,
  layerMap: SemanticPaintLayerMap | null | undefined,
  colorId: string,
): {
  readonly hex: string;
  readonly alpha: number;
  readonly source: "cut_override" | "approved_frozen" | "palette";
} | null {
  const baseSwatch = palette.swatches.find((swatch) => swatch.colorId === colorId) ?? null;
  const alpha = baseSwatch ? clampSemanticAlpha(baseSwatch.alpha, 1) : 1;

  const cutOverride = layerMap?.cutColorOverrides[colorId];
  if (cutOverride?.hex) {
    return {
      hex: normalizeSwatchHex(cutOverride.hex, "#3B82F6"),
      alpha,
      source: "cut_override",
    };
  }

  if (layerMap?.approvalStatus === "approved") {
    const frozenHex = layerMap.frozenColorHexById[colorId];
    if (frozenHex) {
      return {
        hex: normalizeSwatchHex(frozenHex, "#3B82F6"),
        alpha,
        source: "approved_frozen",
      };
    }
  }

  if (!baseSwatch) return null;
  return {
    hex: normalizeSwatchHex(baseSwatch.hex, "#3B82F6"),
    alpha,
    source: "palette",
  };
}

export function snapshotPaletteHexMap(palette: SemanticPaletteState): Record<string, string> {
  const snapshot: Record<string, string> = {};
  for (const swatch of palette.swatches) {
    snapshot[swatch.colorId] = normalizeSwatchHex(swatch.hex, "#3B82F6");
  }
  return snapshot;
}

export function summarizeSwatchUsage(
  projectState: SemanticPaintProjectState,
): Readonly<Record<string, SwatchUsageSummary>> {
  const accumulator = new Map<
    string,
    { layerIds: Set<string>; regionCount: number; pixelCount: number }
  >();
  for (const swatch of projectState.palette.swatches) {
    accumulator.set(swatch.colorId, {
      layerIds: new Set<string>(),
      regionCount: 0,
      pixelCount: 0,
    });
  }
  for (const layerMap of Object.values(projectState.layers)) {
    for (const region of layerMap.regions) {
      let entry = accumulator.get(region.colorId);
      if (!entry) {
        entry = { layerIds: new Set<string>(), regionCount: 0, pixelCount: 0 };
        accumulator.set(region.colorId, entry);
      }
      entry.layerIds.add(layerMap.layerId);
      entry.regionCount += 1;
      entry.pixelCount += region.pixelCount;
    }
  }
  const result: Record<string, SwatchUsageSummary> = {};
  for (const [colorId, entry] of accumulator.entries()) {
    result[colorId] = {
      colorId,
      layerIds: Array.from(entry.layerIds),
      regionCount: entry.regionCount,
      pixelCount: entry.pixelCount,
    };
  }
  return result;
}

function pixelLuminance(r: number, g: number, b: number): number {
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

function isBorderTransparentMajority(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): boolean {
  let borderSamples = 0;
  let transparentSamples = 0;
  for (let x = 0; x < width; x += 1) {
    const topA = rgba[x * 4 + 3] ?? 0;
    const botA = rgba[((height - 1) * width + x) * 4 + 3] ?? 0;
    borderSamples += 2;
    if (topA < 96) transparentSamples += 1;
    if (botA < 96) transparentSamples += 1;
  }
  for (let y = 1; y < height - 1; y += 1) {
    const leftA = rgba[y * width * 4 + 3] ?? 0;
    const rightA = rgba[(y * width + (width - 1)) * 4 + 3] ?? 0;
    borderSamples += 2;
    if (leftA < 96) transparentSamples += 1;
    if (rightA < 96) transparentSamples += 1;
  }
  return borderSamples > 0 && transparentSamples * 2 > borderSamples;
}

/**
 * 線画の境界ピクセル（1 = 線/壁、0 = 塗り可能領域）を抽出する。
 * 透明背景上の線画と、白紙などの不透明背景上の暗色線画の双方に対応する。
 */
export function buildLineArtBarrierMask(
  sourceRgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  options?: {
    readonly lineThreshold?: number;
    readonly lineDetectionMode?: LineDetectionMode;
    readonly colorTolerance?: number;
    readonly seedIndex?: number;
  },
): Uint8Array {
  const total = width * height;
  const barrier = new Uint8Array(total);
  const lineThreshold = clampSemanticInt(
    options?.lineThreshold ?? SEMANTIC_LINE_THRESHOLD_DEFAULT,
    SEMANTIC_LINE_THRESHOLD_MIN,
    SEMANTIC_LINE_THRESHOLD_MAX,
    SEMANTIC_LINE_THRESHOLD_DEFAULT,
  );
  const mode = options?.lineDetectionMode ?? "line_art";

  if (mode === "color_tolerance" && options?.seedIndex !== undefined) {
    const tolerance = clampSemanticInt(options.colorTolerance ?? 32, 0, 255, 32);
    const sOff = options.seedIndex * 4;
    const sr = sourceRgba[sOff] ?? 0;
    const sg = sourceRgba[sOff + 1] ?? 0;
    const sb = sourceRgba[sOff + 2] ?? 0;
    const sa = sourceRgba[sOff + 3] ?? 0;
    for (let i = 0; i < total; i += 1) {
      const off = i * 4;
      const diff = Math.max(
        Math.abs((sourceRgba[off] ?? 0) - sr),
        Math.abs((sourceRgba[off + 1] ?? 0) - sg),
        Math.abs((sourceRgba[off + 2] ?? 0) - sb),
        Math.abs((sourceRgba[off + 3] ?? 0) - sa),
      );
      if (diff > tolerance) {
        barrier[i] = 1;
      }
    }
    return barrier;
  }

  const transparentCanvas =
    options?.seedIndex !== undefined
      ? (sourceRgba[options.seedIndex * 4 + 3] ?? 0) < 96
      : isBorderTransparentMajority(sourceRgba, width, height);

  if (transparentCanvas) {
    for (let i = 0; i < total; i += 1) {
      if ((sourceRgba[i * 4 + 3] ?? 0) >= 96) {
        barrier[i] = 1;
      }
    }
    return barrier;
  }

  for (let i = 0; i < total; i += 1) {
    const off = i * 4;
    const a = sourceRgba[off + 3] ?? 0;
    if (a < 96) continue;
    const lum = pixelLuminance(
      sourceRgba[off] ?? 0,
      sourceRgba[off + 1] ?? 0,
      sourceRgba[off + 2] ?? 0,
    );
    if (lum <= lineThreshold) {
      barrier[i] = 1;
    }
  }
  return barrier;
}

/**
 * 分離型 1D ウィンドウ最大値による O(W*H) の形態学的膨張（チェビシェフ半径 radius）。
 */
export function dilateBinaryMaskSeparable(
  mask: Uint8Array,
  width: number,
  height: number,
  radius: number,
): Uint8Array {
  if (radius <= 0) return new Uint8Array(mask);
  const total = width * height;
  const horiz = new Uint8Array(total);
  const out = new Uint8Array(total);

  // Horizontal pass using running window count
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let count = 0;
    const initEnd = Math.min(width - 1, radius);
    for (let x = 0; x <= initEnd; x += 1) {
      count += mask[row + x];
    }
    for (let x = 0; x < width; x += 1) {
      if (count > 0) horiz[row + x] = 1;
      const enterX = x + radius + 1;
      const leaveX = x - radius;
      if (enterX < width) count += mask[row + enterX];
      if (leaveX >= 0) count -= mask[row + leaveX];
    }
  }

  // Vertical pass using running window count
  for (let x = 0; x < width; x += 1) {
    let count = 0;
    const initEnd = Math.min(height - 1, radius);
    for (let y = 0; y <= initEnd; y += 1) {
      count += horiz[y * width + x];
    }
    for (let y = 0; y < height; y += 1) {
      if (count > 0) out[y * width + x] = 1;
      const enterY = y + radius + 1;
      const leaveY = y - radius;
      if (enterY < height) count += horiz[enterY * width + x];
      if (leaveY >= 0) count -= horiz[leaveY * width + x];
    }
  }

  return out;
}

/**
 * 壁マスク（lineMask）を絶対に越えずに、指定ステップ数だけ内側へ測地的膨張し、
 * 隙間閉じ膨張で後退した内壁際・鋭角隅の塗り領域を漏れゼロで復元する。
 */
function geodesicDilateInsideNonBarrier(
  seedMask: Uint8Array,
  lineMask: Uint8Array,
  width: number,
  height: number,
  steps: number,
): Uint8Array {
  const result = new Uint8Array(seedMask);
  if (steps <= 0) return result;

  const total = width * height;
  let frontier: number[] = [];
  for (let i = 0; i < total; i += 1) {
    if (result[i] !== 0) frontier.push(i);
  }

  for (let step = 0; step < steps && frontier.length > 0; step += 1) {
    const nextFrontier: number[] = [];
    for (let fi = 0; fi < frontier.length; fi += 1) {
      const idx = frontier[fi];
      const x = idx % width;
      const y = (idx - x) / width;

      const leftOpen = x > 0 && lineMask[idx - 1] === 0;
      const rightOpen = x + 1 < width && lineMask[idx + 1] === 0;
      const upOpen = y > 0 && lineMask[idx - width] === 0;
      const downOpen = y + 1 < height && lineMask[idx + width] === 0;

      if (leftOpen && result[idx - 1] === 0) {
        result[idx - 1] = 1;
        nextFrontier.push(idx - 1);
      }
      if (rightOpen && result[idx + 1] === 0) {
        result[idx + 1] = 1;
        nextFrontier.push(idx + 1);
      }
      if (upOpen && result[idx - width] === 0) {
        result[idx - width] = 1;
        nextFrontier.push(idx - width);
      }
      if (downOpen && result[idx + width] === 0) {
        result[idx + width] = 1;
        nextFrontier.push(idx + width);
      }

      // 対角ステップは少なくとも一方の直交近傍が開いている場合のみ許可（1px斜め線を跨がない）
      if ((leftOpen || upOpen) && x > 0 && y > 0) {
        const nIdx = idx - width - 1;
        if (lineMask[nIdx] === 0 && result[nIdx] === 0) {
          result[nIdx] = 1;
          nextFrontier.push(nIdx);
        }
      }
      if ((rightOpen || upOpen) && x + 1 < width && y > 0) {
        const nIdx = idx - width + 1;
        if (lineMask[nIdx] === 0 && result[nIdx] === 0) {
          result[nIdx] = 1;
          nextFrontier.push(nIdx);
        }
      }
      if ((leftOpen || downOpen) && x > 0 && y + 1 < height) {
        const nIdx = idx + width - 1;
        if (lineMask[nIdx] === 0 && result[nIdx] === 0) {
          result[nIdx] = 1;
          nextFrontier.push(nIdx);
        }
      }
      if ((rightOpen || downOpen) && x + 1 < width && y + 1 < height) {
        const nIdx = idx + width + 1;
        if (lineMask[nIdx] === 0 && result[nIdx] === 0) {
          result[nIdx] = 1;
          nextFrontier.push(nIdx);
        }
      }
    }
    frontier = nextFrontier;
  }

  return result;
}

function floodFillOnOpenMask(
  barrierMask: Uint8Array,
  width: number,
  height: number,
  startIndices: readonly number[],
): Uint8Array {
  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  for (let i = 0; i < startIndices.length; i += 1) {
    const s = startIndices[i];
    if (s >= 0 && s < total && barrierMask[s] === 0 && visited[s] === 0) {
      visited[s] = 1;
      queue[tail++] = s;
    }
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;

    if (x > 0) {
      const n = idx - 1;
      if (barrierMask[n] === 0 && visited[n] === 0) {
        visited[n] = 1;
        queue[tail++] = n;
      }
    }
    if (x + 1 < width) {
      const n = idx + 1;
      if (barrierMask[n] === 0 && visited[n] === 0) {
        visited[n] = 1;
        queue[tail++] = n;
      }
    }
    if (y > 0) {
      const n = idx - width;
      if (barrierMask[n] === 0 && visited[n] === 0) {
        visited[n] = 1;
        queue[tail++] = n;
      }
    }
    if (y + 1 < height) {
      const n = idx + width;
      if (barrierMask[n] === 0 && visited[n] === 0) {
        visited[n] = 1;
        queue[tail++] = n;
      }
    }
  }

  return visited;
}

function buildExteriorMask(
  lineMask: Uint8Array,
  dilatedBarrier: Uint8Array,
  width: number,
  height: number,
  dilationRadius: number,
): Uint8Array {
  const borderSeeds: number[] = [];
  for (let x = 0; x < width; x += 1) {
    borderSeeds.push(x);
    if (height > 1) borderSeeds.push((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y += 1) {
    borderSeeds.push(y * width);
    if (width > 1) borderSeeds.push(y * width + (width - 1));
  }
  const exteriorCore = floodFillOnOpenMask(dilatedBarrier, width, height, borderSeeds);
  return geodesicDilateInsideNonBarrier(exteriorCore, lineMask, width, height, dilationRadius);
}

/**
 * 線の隙間を閉じた後、壁際のアンチエイリアス縁（lineMask 内の半明度フリンジのみ）へ
 * 最大 expandPx だけ拡張し、白縁（アンチギャップ）を消す。
 * 背景画素は lineMask 外のため、拡張によって隙間外へ漏れることはない。
 */
function expandIntoAntialiasedLineEdge(
  filledMask: Uint8Array,
  lineMask: Uint8Array,
  sourceRgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  expandPx: number,
): Uint8Array {
  const safeExpand = clampSemanticInt(expandPx, SEMANTIC_EXPAND_PX_MIN, SEMANTIC_EXPAND_PX_MAX, 0);
  if (safeExpand <= 0) return filledMask;

  const out = new Uint8Array(filledMask);
  let frontier: number[] = [];
  const total = width * height;
  for (let i = 0; i < total; i += 1) {
    if (out[i] !== 0) frontier.push(i);
  }

  for (let step = 0; step < safeExpand && frontier.length > 0; step += 1) {
    const nextFrontier: number[] = [];
    for (let fi = 0; fi < frontier.length; fi += 1) {
      const idx = frontier[fi];
      const x = idx % width;
      const y = (idx - x) / width;
      const neighbors: number[] = [];
      if (x > 0) neighbors.push(idx - 1);
      if (x + 1 < width) neighbors.push(idx + 1);
      if (y > 0) neighbors.push(idx - width);
      if (y + 1 < height) neighbors.push(idx + width);

      for (let ni = 0; ni < neighbors.length; ni += 1) {
        const nIdx = neighbors[ni];
        if (out[nIdx] !== 0 || lineMask[nIdx] === 0) continue;
        const off = nIdx * 4;
        const a = sourceRgba[off + 3] ?? 0;
        const lum = pixelLuminance(
          sourceRgba[off] ?? 0,
          sourceRgba[off + 1] ?? 0,
          sourceRgba[off + 2] ?? 0,
        );
        // 濃い主線コア（a >= 220 かつ lum <= 48）は潰さず、アンチエイリアス縁のみ吸収する
        if (a < 220 || lum > 48) {
          out[nIdx] = 1;
          nextFrontier.push(nIdx);
        }
      }
    }
    frontier = nextFrontier;
  }

  return out;
}

function measureMaskMetrics(
  mask: Uint8Array,
  width: number,
  height: number,
): {
  readonly pixelCount: number;
  readonly bounds: SemanticPixelBounds;
  readonly touchedCanvasBorder: boolean;
} {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let pixelCount = 0;
  let touchedCanvasBorder = false;

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (mask[row + x] === 0) continue;
      pixelCount += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        touchedCanvasBorder = true;
      }
    }
  }

  if (pixelCount === 0) {
    return {
      pixelCount: 0,
      bounds: { x: 0, y: 0, width: 0, height: 0 },
      touchedCanvasBorder: false,
    };
  }

  return {
    pixelCount,
    bounds: {
      x: minX,
      y: minY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    },
    touchedCanvasBorder,
  };
}

function findNearestOpenCoreSeed(
  seedIdx: number,
  lineMask: Uint8Array,
  dilatedBarrier: Uint8Array,
  width: number,
  height: number,
  maxSteps: number,
): number {
  if (dilatedBarrier[seedIdx] === 0) return seedIdx;
  const total = width * height;
  const visited = new Uint8Array(total);
  const queueIdx = new Int32Array(Math.min(total, (maxSteps * 2 + 3) ** 2 + 16));
  const queueDist = new Int32Array(queueIdx.length);
  let head = 0;
  let tail = 0;

  visited[seedIdx] = 1;
  queueIdx[tail] = seedIdx;
  queueDist[tail] = 0;
  tail += 1;

  while (head < tail) {
    const idx = queueIdx[head];
    const dist = queueDist[head];
    head += 1;
    if (dilatedBarrier[idx] === 0) return idx;
    if (dist >= maxSteps) continue;

    const x = idx % width;
    const y = (idx - x) / width;
    const nexts: number[] = [];
    if (x > 0) nexts.push(idx - 1);
    if (x + 1 < width) nexts.push(idx + 1);
    if (y > 0) nexts.push(idx - width);
    if (y + 1 < height) nexts.push(idx + width);

    for (let i = 0; i < nexts.length; i += 1) {
      const n = nexts[i];
      if (lineMask[n] !== 0 || visited[n] !== 0) continue;
      if (tail >= queueIdx.length) break;
      visited[n] = 1;
      queueIdx[tail] = n;
      queueDist[tail] = dist + 1;
      tail += 1;
    }
  }

  return -1;
}

/**
 * 線の隙間を閉じて周囲へ色漏れさせずに閉領域を塗る実画素バケツ塗りアルゴリズム。
 *
 * 1. 線画バリアを抽出し、`radius = ceil(gapClosePx / 2)` の形態学的膨張で小さな隙間を封鎖
 * 2. 封鎖済み空間でシード点からコア領域を塗りつぶし
 * 3. 線画壁を越えない測地的膨張（`radius` ステップ）で内壁際と隅を漏れゼロで復元
 * 4. 狭小ポケットでコアが潰れた場合は外周閉鎖マスクとの差分で安全に小領域を抽出
 * 5. 任意の `expandPx` でアンチエイリアス縁の白隙間のみを吸収
 */
export function computeGapClosingFloodFill(
  sourceRgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  seedX: number,
  seedY: number,
  options?: GapClosingFloodFillOptions,
): GapClosingFloodFillResult {
  const safeW = Math.floor(width);
  const safeH = Math.floor(height);
  const emptyResult: GapClosingFloodFillResult = {
    mask: new Uint8Array(Math.max(0, safeW * safeH)),
    maskRle: [],
    pixelCount: 0,
    bounds: { x: 0, y: 0, width: 0, height: 0 },
    touchedCanvasBorder: false,
  };
  if (safeW <= 0 || safeH <= 0 || sourceRgba.length < safeW * safeH * 4) {
    return emptyResult;
  }

  const sx = Math.floor(seedX);
  const sy = Math.floor(seedY);
  if (sx < 0 || sx >= safeW || sy < 0 || sy >= safeH) {
    return emptyResult;
  }

  const seedIdx = sy * safeW + sx;
  const gapClosePx = clampSemanticInt(
    options?.gapClosePx ?? SEMANTIC_GAP_CLOSE_DEFAULT,
    SEMANTIC_GAP_CLOSE_MIN,
    SEMANTIC_GAP_CLOSE_MAX,
    SEMANTIC_GAP_CLOSE_DEFAULT,
  );
  const expandPx = clampSemanticInt(
    options?.expandPx ?? SEMANTIC_EXPAND_PX_DEFAULT,
    SEMANTIC_EXPAND_PX_MIN,
    SEMANTIC_EXPAND_PX_MAX,
    SEMANTIC_EXPAND_PX_DEFAULT,
  );

  const lineMask = buildLineArtBarrierMask(sourceRgba, safeW, safeH, {
    lineThreshold: options?.lineThreshold,
    lineDetectionMode: options?.lineDetectionMode,
    colorTolerance: options?.colorTolerance,
    seedIndex: seedIdx,
  });

  if (lineMask[seedIdx] !== 0) {
    return emptyResult;
  }

  let filledMask: Uint8Array;
  if (gapClosePx <= 0) {
    filledMask = floodFillOnOpenMask(lineMask, safeW, safeH, [seedIdx]);
  } else {
    const dilationRadius = Math.ceil(gapClosePx / 2);
    const dilatedBarrier = dilateBinaryMaskSeparable(lineMask, safeW, safeH, dilationRadius);
    const coreSeed = findNearestOpenCoreSeed(
      seedIdx,
      lineMask,
      dilatedBarrier,
      safeW,
      safeH,
      dilationRadius + 1,
    );

    if (coreSeed >= 0) {
      const coreMask = floodFillOnOpenMask(dilatedBarrier, safeW, safeH, [coreSeed]);
      filledMask = geodesicDilateInsideNonBarrier(coreMask, lineMask, safeW, safeH, dilationRadius);
    } else {
      // 狭小ポケット（幅 <= 2*r）の場合は外周マスクで隙間外を遮断してからシード領域を塗る
      const exteriorMask = buildExteriorMask(
        lineMask,
        dilatedBarrier,
        safeW,
        safeH,
        dilationRadius,
      );
      if (exteriorMask[seedIdx] !== 0) {
        return emptyResult;
      }
      const combinedBarrier = new Uint8Array(safeW * safeH);
      for (let i = 0; i < combinedBarrier.length; i += 1) {
        if (lineMask[i] !== 0 || exteriorMask[i] !== 0) {
          combinedBarrier[i] = 1;
        }
      }
      filledMask = floodFillOnOpenMask(combinedBarrier, safeW, safeH, [seedIdx]);
    }
  }

  const finalMask = expandIntoAntialiasedLineEdge(
    filledMask,
    lineMask,
    sourceRgba,
    safeW,
    safeH,
    expandPx,
  );
  const metrics = measureMaskMetrics(finalMask, safeW, safeH);

  return {
    mask: finalMask,
    maskRle: encodeMaskToRle(finalMask),
    pixelCount: metrics.pixelCount,
    bounds: metrics.bounds,
    touchedCanvasBorder: metrics.touchedCanvasBorder,
  };
}

/**
 * 線画と既存の塗り結果（＋意図した透明の除外領域）から、
 * 閉じられた未着色（塗り残し）候補を座標・面積付きで自動検出する。
 */
export function detectUnpaintedRegions(
  sourceRgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  layerMap: SemanticPaintLayerMap | null | undefined,
  options?: DetectUnpaintedOptions,
): UnpaintedCandidate[] {
  const safeW = Math.floor(width);
  const safeH = Math.floor(height);
  if (safeW <= 0 || safeH <= 0 || sourceRgba.length < safeW * safeH * 4) {
    return [];
  }

  const total = safeW * safeH;
  const gapClosePx = clampSemanticInt(
    options?.gapClosePx ?? SEMANTIC_GAP_CLOSE_DEFAULT,
    SEMANTIC_GAP_CLOSE_MIN,
    SEMANTIC_GAP_CLOSE_MAX,
    SEMANTIC_GAP_CLOSE_DEFAULT,
  );
  const minAreaPx = clampSemanticInt(
    options?.minAreaPx ?? SEMANTIC_MIN_UNPAINTED_AREA_DEFAULT,
    1,
    total,
    SEMANTIC_MIN_UNPAINTED_AREA_DEFAULT,
  );
  const ignoreBorderExterior = options?.ignoreCanvasBorderExterior ?? true;

  const lineMask = buildLineArtBarrierMask(sourceRgba, safeW, safeH, {
    lineThreshold: options?.lineThreshold,
    lineDetectionMode: "line_art",
  });

  const coveredMask = new Uint8Array(total);
  if (layerMap) {
    const sameDims = layerMap.width === safeW && layerMap.height === safeH;
    for (const region of layerMap.regions) {
      if (sameDims) {
        paintRleIntoMask(coveredMask, region.maskRle, 1);
      } else {
        const srcMask = decodeRleToMask(region.maskRle, layerMap.width * layerMap.height);
        for (let y = 0; y < safeH; y += 1) {
          const sy = Math.min(layerMap.height - 1, Math.floor((y * layerMap.height) / safeH));
          for (let x = 0; x < safeW; x += 1) {
            const sx = Math.min(layerMap.width - 1, Math.floor((x * layerMap.width) / safeW));
            if (srcMask[sy * layerMap.width + sx] !== 0) {
              coveredMask[y * safeW + x] = 1;
            }
          }
        }
      }
    }
    for (const excluded of layerMap.excludedRegions) {
      if (sameDims) {
        paintRleIntoMask(coveredMask, excluded.maskRle, 1);
      } else {
        const srcMask = decodeRleToMask(excluded.maskRle, layerMap.width * layerMap.height);
        for (let y = 0; y < safeH; y += 1) {
          const sy = Math.min(layerMap.height - 1, Math.floor((y * layerMap.height) / safeH));
          for (let x = 0; x < safeW; x += 1) {
            const sx = Math.min(layerMap.width - 1, Math.floor((x * layerMap.width) / safeW));
            if (srcMask[sy * layerMap.width + sx] !== 0) {
              coveredMask[y * safeW + x] = 1;
            }
          }
        }
      }
    }
  }

  const dilationRadius = gapClosePx > 0 ? Math.ceil(gapClosePx / 2) : 0;
  const dilatedBarrier =
    dilationRadius > 0
      ? dilateBinaryMaskSeparable(lineMask, safeW, safeH, dilationRadius)
      : lineMask;
  const exteriorMask = ignoreBorderExterior
    ? buildExteriorMask(lineMask, dilatedBarrier, safeW, safeH, dilationRadius)
    : new Uint8Array(total);

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const candidates: UnpaintedCandidate[] = [];

  for (let startIdx = 0; startIdx < total; startIdx += 1) {
    if (
      visited[startIdx] !== 0 ||
      lineMask[startIdx] !== 0 ||
      coveredMask[startIdx] !== 0 ||
      exteriorMask[startIdx] !== 0
    ) {
      continue;
    }

    let head = 0;
    let tail = 0;
    visited[startIdx] = 1;
    queue[tail++] = startIdx;

    let minX = safeW;
    let minY = safeH;
    let maxX = -1;
    let maxY = -1;
    let sumX = 0;
    let sumY = 0;
    let touchesExterior = false;
    let allInsideDilatedBarrier = true;

    while (head < tail) {
      const idx = queue[head++];
      const x = idx % safeW;
      const y = (idx - x) / safeW;
      if (dilatedBarrier[idx] === 0) allInsideDilatedBarrier = false;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      sumX += x;
      sumY += y;

      if (x > 0) {
        const n = idx - 1;
        if (exteriorMask[n] !== 0) touchesExterior = true;
        if (
          visited[n] === 0 &&
          lineMask[n] === 0 &&
          coveredMask[n] === 0 &&
          exteriorMask[n] === 0
        ) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (x + 1 < safeW) {
        const n = idx + 1;
        if (exteriorMask[n] !== 0) touchesExterior = true;
        if (
          visited[n] === 0 &&
          lineMask[n] === 0 &&
          coveredMask[n] === 0 &&
          exteriorMask[n] === 0
        ) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (y > 0) {
        const n = idx - safeW;
        if (exteriorMask[n] !== 0) touchesExterior = true;
        if (
          visited[n] === 0 &&
          lineMask[n] === 0 &&
          coveredMask[n] === 0 &&
          exteriorMask[n] === 0
        ) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
      if (y + 1 < safeH) {
        const n = idx + safeW;
        if (exteriorMask[n] !== 0) touchesExterior = true;
        if (
          visited[n] === 0 &&
          lineMask[n] === 0 &&
          coveredMask[n] === 0 &&
          exteriorMask[n] === 0
        ) {
          visited[n] = 1;
          queue[tail++] = n;
        }
      }
    }

    // すでに塗り終えた領域の壁厚部分にだけ残る隙間スロット断片は塗り残し候補から除外する
    if (ignoreBorderExterior && touchesExterior && allInsideDilatedBarrier) {
      continue;
    }

    const pixelCount = tail;
    if (pixelCount < minAreaPx) continue;

    const centroidX = Math.round(sumX / pixelCount);
    const centroidY = Math.round(sumY / pixelCount);

    // 必ず領域内部に含まれるピクセルを seedX/seedY として選ぶ（重心に最も近い領域内点）
    let bestSeedIdx = queue[0];
    let bestDistSq = Number.POSITIVE_INFINITY;
    const compMask = new Uint8Array(total);
    for (let i = 0; i < tail; i += 1) {
      const idx = queue[i];
      compMask[idx] = 1;
      const px = idx % safeW;
      const py = (idx - px) / safeW;
      const dSq = (px - centroidX) ** 2 + (py - centroidY) ** 2;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestSeedIdx = idx;
      }
    }

    const seedX = bestSeedIdx % safeW;
    const seedY = (bestSeedIdx - seedX) / safeW;
    const bounds: SemanticPixelBounds = {
      x: minX,
      y: minY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    };

    candidates.push({
      candidateId: `unp_${bounds.x}_${bounds.y}_${bounds.width}x${bounds.height}_${pixelCount}`,
      bounds,
      centroidX,
      centroidY,
      seedX,
      seedY,
      pixelCount,
      maskRle: encodeMaskToRle(compMask),
    });
  }

  // 上から下、左から右の決定論的な見回り順で並べる
  candidates.sort((a, b) => {
    const dy = a.bounds.y - b.bounds.y;
    if (dy !== 0) return dy;
    const dx = a.bounds.x - b.bounds.x;
    if (dx !== 0) return dx;
    return b.pixelCount - a.pixelCount;
  });

  return candidates;
}

/**
 * 選択中のレイヤー RGBA バッファへ、パレット紐づけ塗りマップを実画素合成する。
 *
 * - プレビューと書き出し（PNG / JPEG / SNS 一括書き出し）で完全同一の画素結果を生成する
 * - 塗り残しハイライト等の確認用 UI は一切描画しない
 */
export function applySemanticPaintToRgbaBuffer(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  palette: SemanticPaletteState,
  layerMap: SemanticPaintLayerMap | null | undefined,
  options?: {
    readonly preserveLineArt?: boolean;
    readonly lineThreshold?: number;
  },
): Uint8ClampedArray {
  if (!hasActiveSemanticPaintForLayer(layerMap) || !layerMap) {
    return rgba;
  }

  const safeW = Math.floor(width);
  const safeH = Math.floor(height);
  if (safeW <= 0 || safeH <= 0 || rgba.length < safeW * safeH * 4) {
    return rgba;
  }

  const preserveLineArt = options?.preserveLineArt ?? true;
  const lineThreshold = clampSemanticInt(
    options?.lineThreshold ?? SEMANTIC_LINE_THRESHOLD_DEFAULT,
    SEMANTIC_LINE_THRESHOLD_MIN,
    SEMANTIC_LINE_THRESHOLD_MAX,
    SEMANTIC_LINE_THRESHOLD_DEFAULT,
  );

  const mapW = layerMap.width;
  const mapH = layerMap.height;
  const sameDims = mapW === safeW && mapH === safeH;

  for (const region of layerMap.regions) {
    const resolved = resolveEffectiveSwatchColorForLayer(palette, layerMap, region.colorId);
    if (!resolved || resolved.alpha <= 0) continue;

    const rgb = hexToRgb(resolved.hex);
    const alpha = clampSemanticAlpha(resolved.alpha, 1);

    const compositePixel = (destIdx: number) => {
      const off = destIdx * 4;
      const dstR = rgba[off];
      const dstG = rgba[off + 1];
      const dstB = rgba[off + 2];
      const dstA = rgba[off + 3];

      let outR = rgb.r;
      let outG = rgb.g;
      let outB = rgb.b;

      // 主線保持が有効な場合、不透明な暗色線画ピクセル（アンチエイリアス縁含む）には乗算合成して線を潰さない
      if (preserveLineArt && dstA >= 96) {
        const lum = pixelLuminance(dstR, dstG, dstB);
        if (lum < lineThreshold) {
          outR = Math.round((rgb.r * dstR) / 255);
          outG = Math.round((rgb.g * dstG) / 255);
          outB = Math.round((rgb.b * dstB) / 255);
        }
      }

      if (alpha >= 0.999) {
        rgba[off] = outR;
        rgba[off + 1] = outG;
        rgba[off + 2] = outB;
        rgba[off + 3] = 255;
      } else {
        const inv = 1 - alpha;
        const dstNormA = dstA / 255;
        const outA = alpha + dstNormA * inv;
        if (outA <= 0) {
          rgba[off + 3] = 0;
        } else {
          rgba[off] = Math.round((outR * alpha + dstR * dstNormA * inv) / outA);
          rgba[off + 1] = Math.round((outG * alpha + dstG * dstNormA * inv) / outA);
          rgba[off + 2] = Math.round((outB * alpha + dstB * dstNormA * inv) / outA);
          rgba[off + 3] = Math.round(outA * 255);
        }
      }
    };

    if (sameDims) {
      const total = safeW * safeH;
      for (let i = 0; i + 1 < region.maskRle.length; i += 2) {
        const start = Math.max(0, Math.floor(region.maskRle[i]));
        const len = Math.max(0, Math.floor(region.maskRle[i + 1]));
        const end = Math.min(total, start + len);
        for (let p = start; p < end; p += 1) {
          compositePixel(p);
        }
      }
    } else {
      const srcMask = decodeRleToMask(region.maskRle, mapW * mapH);
      for (let y = 0; y < safeH; y += 1) {
        const sy = Math.min(mapH - 1, Math.floor((y * mapH) / safeH));
        const destRow = y * safeW;
        const srcRow = sy * mapW;
        for (let x = 0; x < safeW; x += 1) {
          const sx = Math.min(mapW - 1, Math.floor((x * mapW) / safeW));
          if (srcMask[srcRow + sx] !== 0) {
            compositePixel(destRow + x);
          }
        }
      }
    }
  }

  return rgba;
}

export function applySemanticPaintToImageData(
  imageData: { readonly width: number; readonly height: number; readonly data: Uint8ClampedArray },
  palette: SemanticPaletteState,
  layerMap: SemanticPaintLayerMap | null | undefined,
  options?: {
    readonly preserveLineArt?: boolean;
    readonly lineThreshold?: number;
  },
): void {
  applySemanticPaintToRgbaBuffer(
    imageData.data,
    imageData.width,
    imageData.height,
    palette,
    layerMap,
    options,
  );
}

/**
 * 既存の塗りマップから指定マスクと重なる画素を取り除き、
 * 後から別色で塗り直した領域が重複・ちらつきを起こさないようにする。
 */
export function subtractMaskFromRegions(
  regions: readonly SemanticPaintRegion[],
  subtractMask: Uint8Array,
  width: number,
  height: number,
): SemanticPaintRegion[] {
  const total = width * height;
  const nextRegions: SemanticPaintRegion[] = [];

  for (const region of regions) {
    const mask = decodeRleToMask(region.maskRle, total);
    let modified = false;
    for (let i = 0; i < total; i += 1) {
      if (mask[i] !== 0 && subtractMask[i] !== 0) {
        mask[i] = 0;
        modified = true;
      }
    }
    if (!modified) {
      nextRegions.push(region);
      continue;
    }
    const metrics = measureMaskMetrics(mask, width, height);
    if (metrics.pixelCount === 0) continue;
    nextRegions.push({
      ...region,
      pixelCount: metrics.pixelCount,
      bounds: metrics.bounds,
      maskRle: encodeMaskToRle(mask),
    });
  }

  return nextRegions;
}
