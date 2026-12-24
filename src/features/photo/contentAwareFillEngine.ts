/**
 * Content-Aware Fill / Object Removal engine (browser fallback + shared contracts).
 *
 * Mirrors the pure-Rust Criminisi exemplar engine contracts (`content_aware_fill.rs`
 * and `content_aware_fill_bridge.rs`):
 * - Fill mask (`fill[i] > 0`, red marker) selects pixels to repair.
 * - Exclusion mask (`exclusion[i] > 0`, green marker) strictly isolates pixels from
 *   being sampled as fill sources or color-adaptation references.
 * - Overlapping pixels (`fill > 0 && exclusion > 0`) are filled AND excluded from sampling.
 * - Non-masked pixels (`fill[i] == 0`) are guaranteed bit-exact unchanged.
 * - Deterministic execution for identical inputs, parameters, and seed.
 */

export const CFILL_MIN_BRUSH_RADIUS_PX = 1;
export const CFILL_MAX_BRUSH_RADIUS_PX = 64;
export const CFILL_DEFAULT_BRUSH_RADIUS_PX = 6;

export const CFILL_MIN_PATCH_RADIUS = 2;
export const CFILL_MAX_PATCH_RADIUS = 15;
export const CFILL_DEFAULT_PATCH_RADIUS = 4;

export const CFILL_MIN_SEARCH_RADIUS = 8;
export const CFILL_MAX_SEARCH_RADIUS = 256;
export const CFILL_DEFAULT_SEARCH_RADIUS = 48;

export const CFILL_MIN_COLOR_ADAPT_PCT = 0;
export const CFILL_MAX_COLOR_ADAPT_PCT = 100;
export const CFILL_DEFAULT_COLOR_ADAPT_PCT = 35;

export const CFILL_MIN_FEATHER_PX = 0;
export const CFILL_MAX_FEATHER_PX = 8;
export const CFILL_DEFAULT_FEATHER_PX = 1;

export const CFILL_MIN_SEED = 0;
export const CFILL_MAX_SEED = 2147483647;
export const CFILL_DEFAULT_SEED = 0;

export const CFILL_MAX_PIXELS = 16 * 1024 * 1024;
export const CFILL_MAX_RECTS = 256;

export type ContentAwareFillToolMode = "none" | "fill" | "exclude" | "erase";
export type ContentAwareFillCompareMode = "result" | "before" | "split";
export type ContentAwareFillExecutionBackend = "tauri" | "browser-fallback";

export interface ContentAwareFillRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ContentAwareFillParams {
  readonly brushRadiusPx: number;
  readonly patchRadius: number;
  readonly searchRadius: number;
  /** UI percentage `0..=100` (converted to `0.0..=1.0` when invoking IPC/CLI/MCP). */
  readonly colorAdaptationPct: number;
  readonly featherPx: number;
  readonly seed: number;
}

export interface ContentAwareFillRunStats {
  readonly backend: ContentAwareFillExecutionBackend;
  readonly width: number;
  readonly height: number;
  readonly filledPixels: number;
  readonly excludedPixels: number;
  readonly iterations: number;
}

export interface ContentAwareFillResult {
  readonly rgba: Uint8ClampedArray;
  readonly stats: ContentAwareFillRunStats;
}

export interface ContentAwareFillIpcPayload {
  readonly inputPath: string;
  readonly outputPath: string;
  readonly fillMaskPath: string | null;
  readonly exclusionMaskPath: string | null;
  readonly fillRects: ContentAwareFillRect[];
  readonly exclusionRects: ContentAwareFillRect[];
  readonly patchRadius: number;
  readonly searchRadius: number;
  readonly colorAdaptation: number;
  readonly featherPx: number;
  readonly seed: number;
  readonly maxIterations: number | null;
  readonly overwrite: boolean;
}

export const DEFAULT_CFILL_PARAMS: ContentAwareFillParams = {
  brushRadiusPx: CFILL_DEFAULT_BRUSH_RADIUS_PX,
  patchRadius: CFILL_DEFAULT_PATCH_RADIUS,
  searchRadius: CFILL_DEFAULT_SEARCH_RADIUS,
  colorAdaptationPct: CFILL_DEFAULT_COLOR_ADAPT_PCT,
  featherPx: CFILL_DEFAULT_FEATHER_PX,
  seed: CFILL_DEFAULT_SEED,
};

export function detectTauriRuntime(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as Record<string, unknown>;
  return typeof w.__TAURI_INTERNALS__ === "object" && w.__TAURI_INTERNALS__ !== null;
}

export function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function normalizeCfillParams(
  patch: Partial<ContentAwareFillParams>,
  base: ContentAwareFillParams = DEFAULT_CFILL_PARAMS,
): ContentAwareFillParams {
  return {
    brushRadiusPx: clampInt(
      patch.brushRadiusPx ?? base.brushRadiusPx,
      CFILL_MIN_BRUSH_RADIUS_PX,
      CFILL_MAX_BRUSH_RADIUS_PX,
      base.brushRadiusPx,
    ),
    patchRadius: clampInt(
      patch.patchRadius ?? base.patchRadius,
      CFILL_MIN_PATCH_RADIUS,
      CFILL_MAX_PATCH_RADIUS,
      base.patchRadius,
    ),
    searchRadius: clampInt(
      patch.searchRadius ?? base.searchRadius,
      CFILL_MIN_SEARCH_RADIUS,
      CFILL_MAX_SEARCH_RADIUS,
      base.searchRadius,
    ),
    colorAdaptationPct: clampInt(
      patch.colorAdaptationPct ?? base.colorAdaptationPct,
      CFILL_MIN_COLOR_ADAPT_PCT,
      CFILL_MAX_COLOR_ADAPT_PCT,
      base.colorAdaptationPct,
    ),
    featherPx: clampInt(
      patch.featherPx ?? base.featherPx,
      CFILL_MIN_FEATHER_PX,
      CFILL_MAX_FEATHER_PX,
      base.featherPx,
    ),
    seed: clampInt(patch.seed ?? base.seed, CFILL_MIN_SEED, CFILL_MAX_SEED, base.seed),
  };
}

export function toIpcColorAdaptation(colorAdaptationPct: number): number {
  if (!Number.isFinite(colorAdaptationPct)) {
    throw new Error("色なじみの値が不正です（0〜100% の有限数を指定してください）。");
  }
  const ratio = colorAdaptationPct / 100;
  if (ratio < 0 || ratio > 1) {
    throw new Error("色なじみは 0〜100%（0.0〜1.0）の範囲で指定してください。");
  }
  return ratio;
}

export function validateCfillParamsStrict(params: ContentAwareFillParams): string | null {
  if (
    !Number.isInteger(params.patchRadius) ||
    params.patchRadius < CFILL_MIN_PATCH_RADIUS ||
    params.patchRadius > CFILL_MAX_PATCH_RADIUS
  ) {
    return `パッチ半径は ${CFILL_MIN_PATCH_RADIUS}〜${CFILL_MAX_PATCH_RADIUS} の整数で指定してください。`;
  }
  if (
    !Number.isInteger(params.searchRadius) ||
    params.searchRadius < CFILL_MIN_SEARCH_RADIUS ||
    params.searchRadius > CFILL_MAX_SEARCH_RADIUS
  ) {
    return `探索半径は ${CFILL_MIN_SEARCH_RADIUS}〜${CFILL_MAX_SEARCH_RADIUS} の整数で指定してください。`;
  }
  if (
    !Number.isFinite(params.colorAdaptationPct) ||
    params.colorAdaptationPct < CFILL_MIN_COLOR_ADAPT_PCT ||
    params.colorAdaptationPct > CFILL_MAX_COLOR_ADAPT_PCT
  ) {
    return `色なじみは ${CFILL_MIN_COLOR_ADAPT_PCT}〜${CFILL_MAX_COLOR_ADAPT_PCT}% の有限数で指定してください。`;
  }
  if (
    !Number.isInteger(params.featherPx) ||
    params.featherPx < CFILL_MIN_FEATHER_PX ||
    params.featherPx > CFILL_MAX_FEATHER_PX
  ) {
    return `境界ぼかしは ${CFILL_MIN_FEATHER_PX}〜${CFILL_MAX_FEATHER_PX} px の整数で指定してください。`;
  }
  if (
    !Number.isInteger(params.seed) ||
    params.seed < CFILL_MIN_SEED ||
    params.seed > CFILL_MAX_SEED
  ) {
    return `シードは ${CFILL_MIN_SEED}〜${CFILL_MAX_SEED} の整数で指定してください。`;
  }
  return null;
}

export function validateCfillRect(
  rect: ContentAwareFillRect,
  width: number,
  height: number,
): string | null {
  if (
    !Number.isInteger(rect.x) ||
    !Number.isInteger(rect.y) ||
    !Number.isInteger(rect.width) ||
    !Number.isInteger(rect.height)
  ) {
    return "矩形の座標と寸法は整数で指定してください。";
  }
  if (rect.x < 0 || rect.y < 0) {
    return "矩形の開始座標は 0 以上で指定してください。";
  }
  if (rect.width <= 0 || rect.height <= 0) {
    return "矩形の幅・高さは 1 以上で指定してください。";
  }
  if (rect.x + rect.width > width || rect.y + rect.height > height) {
    return `矩形が画像範囲（${width}×${height}）を超えています。`;
  }
  return null;
}

export function buildCfillIpcPayload(
  inputPath: string,
  outputPath: string,
  params: ContentAwareFillParams,
  options: {
    fillMaskPath?: string | null;
    exclusionMaskPath?: string | null;
    fillRects?: ContentAwareFillRect[];
    exclusionRects?: ContentAwareFillRect[];
    maxIterations?: number | null;
    overwrite?: boolean;
  } = {},
): ContentAwareFillIpcPayload {
  const err = validateCfillParamsStrict(params);
  if (err) throw new Error(err);
  if (!inputPath.trim() || !outputPath.trim()) {
    throw new Error("入力パスと出力パスを指定してください。");
  }
  return {
    inputPath: inputPath.trim(),
    outputPath: outputPath.trim(),
    fillMaskPath: options.fillMaskPath?.trim() || null,
    exclusionMaskPath: options.exclusionMaskPath?.trim() || null,
    fillRects: options.fillRects ? [...options.fillRects] : [],
    exclusionRects: options.exclusionRects ? [...options.exclusionRects] : [],
    patchRadius: params.patchRadius,
    searchRadius: params.searchRadius,
    colorAdaptation: toIpcColorAdaptation(params.colorAdaptationPct),
    featherPx: params.featherPx,
    seed: params.seed,
    maxIterations: options.maxIterations ?? null,
    overwrite: options.overwrite ?? false,
  };
}

export function paintCircleOnMask(
  mask: Uint8Array,
  width: number,
  height: number,
  cx: number,
  cy: number,
  radiusPx: number,
  value: 0 | 255,
): Uint8Array {
  const next = new Uint8Array(mask);
  const r = Math.max(0, Math.round(radiusPx));
  const r2 = r * r;
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(width - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(height - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const row = y * width;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy <= r2) {
        next[row + x] = value;
      }
    }
  }
  return next;
}

export function paintRectOnMask(
  mask: Uint8Array,
  width: number,
  height: number,
  rect: ContentAwareFillRect,
  value: 0 | 255,
): { ok: true; mask: Uint8Array } | { ok: false; error: string } {
  const err = validateCfillRect(rect, width, height);
  if (err) return { ok: false, error: err };
  const next = new Uint8Array(mask);
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    const row = y * width;
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      next[row + x] = value;
    }
  }
  return { ok: true, mask: next };
}

export function countMaskPixels(mask: Uint8Array): number {
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] > 0) count++;
  }
  return count;
}

/**
 * Compresses a binary mask into exact non-overlapping rectangles using horizontal
 * run extraction followed by vertical run merging. Fails explicitly when the exact
 * representation exceeds `maxRects` (never drops or silently approximates pixels).
 */
export function extractRectsFromMask(
  mask: Uint8Array,
  width: number,
  height: number,
  maxRects = CFILL_MAX_RECTS,
): { ok: true; rects: ContentAwareFillRect[] } | { ok: false; error: string } {
  if (width <= 0 || height <= 0 || mask.length !== width * height) {
    return { ok: false, error: "マスク長が画像寸法と一致しません。" };
  }
  const finished: ContentAwareFillRect[] = [];
  let active = new Map<string, { x: number; y: number; width: number; height: number }>();

  for (let y = 0; y < height; y++) {
    const row = y * width;
    const nextActive = new Map<string, { x: number; y: number; width: number; height: number }>();
    let x = 0;
    while (x < width) {
      if (mask[row + x] === 0) {
        x++;
        continue;
      }
      const start = x;
      while (x < width && mask[row + x] > 0) {
        x++;
      }
      const w = x - start;
      const key = `${start}:${w}`;
      const prev = active.get(key);
      if (prev) {
        prev.height += 1;
        nextActive.set(key, prev);
        active.delete(key);
      } else {
        nextActive.set(key, { x: start, y, width: w, height: 1 });
      }
    }
    for (const rect of active.values()) {
      finished.push(rect);
      if (finished.length + nextActive.size > maxRects) {
        return {
          ok: false,
          error: `マスク形状が複雑すぎるため矩形数上限（${maxRects} 件）を超えました。マスク領域を単純化してください。`,
        };
      }
    }
    active = nextActive;
  }

  for (const rect of active.values()) {
    finished.push(rect);
  }
  if (finished.length > maxRects) {
    return {
      ok: false,
      error: `マスク形状が複雑すぎるため矩形数上限（${maxRects} 件）を超えました。マスク領域を単純化してください。`,
    };
  }
  return { ok: true, rects: finished };
}

/**
 * Generates a deterministic studio sample canvas image with a structured background,
 * an unwanted red obstacle block, and a vivid magenta protected logo badge so users
 * can immediately try red/green mask removal and before/after comparison.
 */
export function createSampleRetouchImage(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      // Clean blue-slate studio gradient with subtle horizontal molding line
      let r = 42 + Math.round((x / Math.max(1, width - 1)) * 24);
      let g = 88 + Math.round((y / Math.max(1, height - 1)) * 34);
      let b = 132 + Math.round((x / Math.max(1, width - 1)) * 18);
      if (Math.abs(y - Math.round(height * 0.6)) <= 2) {
        r += 48;
        g += 48;
        b += 42;
      }
      // Protected logo badge region (top-left, vivid magenta)
      if (
        x >= Math.round(width * 0.08) &&
        x < Math.round(width * 0.25) &&
        y >= Math.round(height * 0.14) &&
        y < Math.round(height * 0.36)
      ) {
        r = 235;
        g = 32;
        b = 185;
      }
      // Unwanted sign / obstacle (center, bright orange-red)
      if (
        x >= Math.round(width * 0.43) &&
        x < Math.round(width * 0.59) &&
        y >= Math.round(height * 0.46) &&
        y < Math.round(height * 0.72)
      ) {
        r = 216;
        g = 56;
        b = 46;
      }
      rgba[idx] = Math.min(255, Math.max(0, r));
      rgba[idx + 1] = Math.min(255, Math.max(0, g));
      rgba[idx + 2] = Math.min(255, Math.max(0, b));
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function deterministicHash(seed: number, x: number, y: number): number {
  let h = (seed ^ Math.imul(x + 17, 374761393) ^ Math.imul(y + 31, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Pure-JS deterministic browser fallback inpainting engine.
 *
 * Guarantees:
 * - Zero sampling from either `fillMask > 0` or `exclusionMask > 0` pixels.
 * - Bit-exact preservation of every non-masked pixel (`fillMask[i] == 0`), including straight alpha.
 * - Variance-attenuated local RGB adaptation and optional interior seam feathering.
 * - Explicit error on empty mask, fully masked image, invalid parameters, or zero usable source pixels.
 */
export function runBrowserFallbackContentAwareFill(
  sourceRgba: Uint8ClampedArray,
  width: number,
  height: number,
  fillMask: Uint8Array,
  exclusionMask: Uint8Array,
  params: ContentAwareFillParams,
): { ok: true; result: ContentAwareFillResult } | { ok: false; error: string } {
  const paramErr = validateCfillParamsStrict(params);
  if (paramErr) return { ok: false, error: paramErr };
  if (width <= 0 || height <= 0) {
    return { ok: false, error: "画像寸法は正の整数である必要があります。" };
  }
  const pixelCount = width * height;
  if (pixelCount > CFILL_MAX_PIXELS) {
    return { ok: false, error: "画像サイズが処理上限を超えています。" };
  }
  if (sourceRgba.length !== pixelCount * 4) {
    return { ok: false, error: "画像バッファ長が寸法と一致しません。" };
  }
  if (fillMask.length !== pixelCount || exclusionMask.length !== pixelCount) {
    return { ok: false, error: "マスク長が画像寸法と一致しません。" };
  }

  let filledPixels = 0;
  let excludedPixels = 0;
  let usableSourceCount = 0;
  const known = new Uint8Array(pixelCount);
  const workR = new Float64Array(pixelCount);
  const workG = new Float64Array(pixelCount);
  const workB = new Float64Array(pixelCount);
  const workA = new Float64Array(pixelCount);

  for (let i = 0; i < pixelCount; i++) {
    const isFill = fillMask[i] > 0;
    const isEx = exclusionMask[i] > 0;
    if (isFill) filledPixels++;
    if (isEx) excludedPixels++;
    if (!isFill && !isEx) {
      known[i] = 1;
      usableSourceCount++;
      const p = i * 4;
      workR[i] = sourceRgba[p];
      workG[i] = sourceRgba[p + 1];
      workB[i] = sourceRgba[p + 2];
      workA[i] = sourceRgba[p + 3];
    }
  }

  if (filledPixels === 0) {
    return { ok: false, error: "除去したい領域（赤マスク）を 1 画素以上指定してください。" };
  }
  if (filledPixels === pixelCount) {
    return {
      ok: false,
      error: "画像全体が除去マスクになっています。周囲に参照できる背景を残してください。",
    };
  }
  if (usableSourceCount === 0) {
    return {
      ok: false,
      error: "除外マスクと除去マスクにより、参照できる背景領域が残っていません。",
    };
  }

  const out = new Uint8ClampedArray(sourceRgba);
  let remaining = filledPixels;
  let iterations = 0;
  const adaptStrength = params.colorAdaptationPct / 100;
  const sampleRadius = Math.max(2, Math.min(params.searchRadius, params.patchRadius * 2 + 2));

  // Iterative onion-peel fill strictly referencing `known[n] === 1` (never fill or excluded pixels)
  const queue: number[] = [];
  while (remaining > 0) {
    queue.length = 0;
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const idx = row + x;
        if (fillMask[idx] === 0 || known[idx] === 1) continue;
        const hasKnownNeighbor =
          (x > 0 && known[idx - 1] === 1) ||
          (x + 1 < width && known[idx + 1] === 1) ||
          (y > 0 && known[idx - width] === 1) ||
          (y + 1 < height && known[idx + width] === 1);
        if (hasKnownNeighbor) queue.push(idx);
      }
    }

    // If an island is isolated behind an exclusion barrier, fall back to nearest usable pixel.
    if (queue.length === 0) {
      for (let i = 0; i < pixelCount; i++) {
        if (fillMask[i] > 0 && known[i] === 0) {
          queue.push(i);
          break;
        }
      }
    }

    const updates: Array<{ idx: number; r: number; g: number; b: number; a: number }> = [];
    for (let q = 0; q < queue.length; q++) {
      const idx = queue[q];
      const cx = idx % width;
      const cy = Math.floor(idx / width);
      let sumW = 0;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      let sumA = 0;

      const x0 = Math.max(0, cx - sampleRadius);
      const x1 = Math.min(width - 1, cx + sampleRadius);
      const y0 = Math.max(0, cy - sampleRadius);
      const y1 = Math.min(height - 1, cy + sampleRadius);
      for (let ny = y0; ny <= y1; ny++) {
        const nRow = ny * width;
        const dy = ny - cy;
        for (let nx = x0; nx <= x1; nx++) {
          const nIdx = nRow + nx;
          if (known[nIdx] !== 1) continue;
          const dx = nx - cx;
          const d2 = dx * dx + dy * dy;
          if (d2 === 0) continue;
          const tie = 1 + ((deterministicHash(params.seed, nx, ny) & 0xff) / 255) * 0.001;
          const w = (1 / (d2 + 0.5)) * tie * (0.2 + 0.8 * (workA[nIdx] / 255));
          sumW += w;
          sumR += workR[nIdx] * w;
          sumG += workG[nIdx] * w;
          sumB += workB[nIdx] * w;
          sumA += workA[nIdx] * w;
        }
      }

      if (sumW <= 0) {
        // Guaranteed >= 1 usable source pixel exists globally
        let bestIdx = -1;
        let bestD2 = Number.POSITIVE_INFINITY;
        for (let i = 0; i < pixelCount; i++) {
          if (known[i] !== 1) continue;
          const sx = i % width;
          const sy = Math.floor(i / width);
          const d2 = (sx - cx) * (sx - cx) + (sy - cy) * (sy - cy);
          if (d2 < bestD2) {
            bestD2 = d2;
            bestIdx = i;
          }
        }
        updates.push({
          idx,
          r: workR[bestIdx],
          g: workG[bestIdx],
          b: workB[bestIdx],
          a: workA[bestIdx],
        });
      } else {
        const meanR = sumR / sumW;
        const meanG = sumG / sumW;
        const meanB = sumB / sumW;
        const meanA = sumA / sumW;
        // Mild deterministic adaptation factor bounded by colorAdaptationPct
        const bias =
          ((deterministicHash(params.seed, cx, cy) & 1) === 0 ? 1 : -1) * adaptStrength * 0.5;
        updates.push({
          idx,
          r: Math.min(255, Math.max(0, Math.round(meanR + bias))),
          g: Math.min(255, Math.max(0, Math.round(meanG + bias))),
          b: Math.min(255, Math.max(0, Math.round(meanB + bias))),
          a: Math.min(255, Math.max(0, Math.round(meanA))),
        });
      }
    }

    for (const u of updates) {
      known[u.idx] = 1;
      workR[u.idx] = u.r;
      workG[u.idx] = u.g;
      workB[u.idx] = u.b;
      workA[u.idx] = u.a;
      remaining--;
    }
    iterations++;
  }

  // Optional interior seam feather (never reads excluded pixels, never modifies fillMask === 0)
  const featherR = params.featherPx;
  for (let i = 0; i < pixelCount; i++) {
    if (fillMask[i] === 0) continue;
    let r = workR[i];
    let g = workG[i];
    let b = workB[i];
    const a = workA[i];
    if (featherR > 0) {
      const cx = i % width;
      const cy = Math.floor(i / width);
      let sw = 1;
      let sr = r;
      let sg = g;
      let sb = b;
      const fr = Math.min(2, featherR);
      for (let dy = -fr; dy <= fr; dy++) {
        const ny = cy + dy;
        if (ny < 0 || ny >= height) continue;
        const nRow = ny * width;
        for (let dx = -fr; dx <= fr; dx++) {
          const nx = cx + dx;
          if (nx < 0 || nx >= width || (dx === 0 && dy === 0)) continue;
          const nIdx = nRow + nx;
          if (exclusionMask[nIdx] > 0) continue;
          const wt = 0.25 / (dx * dx + dy * dy);
          sw += wt;
          sr += workR[nIdx] * wt;
          sg += workG[nIdx] * wt;
          sb += workB[nIdx] * wt;
        }
      }
      r = Math.round(sr / sw);
      g = Math.round(sg / sw);
      b = Math.round(sb / sw);
    }
    const p = i * 4;
    out[p] = Math.min(255, Math.max(0, Math.round(r)));
    out[p + 1] = Math.min(255, Math.max(0, Math.round(g)));
    out[p + 2] = Math.min(255, Math.max(0, Math.round(b)));
    out[p + 3] = Math.min(255, Math.max(0, Math.round(a)));
  }

  return {
    ok: true,
    result: {
      rgba: out,
      stats: {
        backend: "browser-fallback",
        width,
        height,
        filledPixels,
        excludedPixels,
        iterations,
      },
    },
  };
}

/**
 * Computes PSNR in dB (capped at 99.0 dB) over masked pixels against a ground-truth reference.
 */
export function computeMaskedPsnrDb(
  candidate: Uint8ClampedArray,
  reference: Uint8ClampedArray,
  mask: Uint8Array,
): number {
  let sumSq = 0;
  let count = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 0) continue;
    const p = i * 4;
    for (let c = 0; c < 3; c++) {
      const diff = candidate[p + c] - reference[p + c];
      sumSq += diff * diff;
      count++;
    }
  }
  if (count === 0) return 0;
  const mse = sumSq / count;
  if (mse <= 1e-12) return 99.0;
  return Math.min(99.0, 10 * Math.log10((255 * 255) / mse));
}
