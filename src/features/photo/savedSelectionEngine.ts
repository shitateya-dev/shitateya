import type { PathSelectionMaskState } from "./photoProStore";
import type { SelectionRegion, SelectionShape } from "./selectionGeometry";

export const SAVED_SELECTION_MAX_DIM = 4096;
export const SAVED_SELECTION_MAX_PIXELS = 8_294_400;
export const SAVED_SELECTION_NAME_MAX_LEN = 48;
export const SAVED_SELECTION_FEATHER_MIN = 0;
export const SAVED_SELECTION_FEATHER_MAX = 100;
export const SAVED_SELECTION_MORPH_MIN = -100;
export const SAVED_SELECTION_MORPH_MAX = 100;
export const SAVED_SELECTION_PACK_FORMAT = "shitateya-saved-selections";
export const SAVED_SELECTION_PACK_VERSION = 1;
export const SAVED_SELECTION_PACK_MAX_BYTES = 1_048_576;
export const SAVED_SELECTION_PACK_MAX_DEPTH = 16;
export const SAVED_SELECTION_PACK_MAX_NODES = 10_000;
export const SAVED_SELECTION_MAX_CHANNELS = 128;

export type SelectionCombineMode = "replace" | "add" | "subtract" | "intersect";
export type SavedSelectionDuplicateMode = "skip" | "rename" | "overwrite";

export interface SelectionBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SavedSelectionChannel {
  readonly id: string;
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly featherPx: number;
  readonly inverted: boolean;
  readonly favorite: boolean;
  readonly bounds: SelectionBounds;
  readonly coveragePct: number;
  /** 可逆 RLE 圧縮された 8bit アルファマスク（0..255, width * height 画素） */
  readonly alphaMaskRle: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SavedSelectionEvaluation {
  readonly isEmpty: boolean;
  readonly selection: SelectionRegion | null;
  readonly pathSelectionMask: PathSelectionMaskState | null;
  readonly inverted: boolean;
  readonly effectiveAlpha: Uint8Array;
  readonly coveragePct: number;
  readonly bounds: SelectionBounds | null;
}

export interface SavedSelectionNameValidationResult {
  readonly ok: boolean;
  readonly normalizedName: string;
  readonly error?: string;
}

export interface SavedSelectionPackExportResult {
  readonly ok: boolean;
  readonly json?: string;
  readonly count: number;
  readonly error?: string;
}

export interface SavedSelectionPackImportResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly channels: readonly SavedSelectionChannel[];
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly rejected: number;
}

export const SELECTION_COMBINE_MODE_LABELS: Readonly<Record<SelectionCombineMode, string>> = {
  replace: "置換",
  add: "加算",
  subtract: "減算",
  intersect: "交差",
};

const MAX_RLE_RUN_LENGTH = SAVED_SELECTION_MAX_PIXELS;
const UTF8_ENCODER = new TextEncoder();
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

let channelIdSeq = 1;

function nextChannelId(): string {
  const seq = channelIdSeq;
  channelIdSeq += 1;
  return `ssel_${Date.now().toString(36)}_${seq}`;
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function clampSavedSelectionFeatherPx(featherPx: number): number {
  if (!Number.isFinite(featherPx)) return 0;
  return Math.max(
    SAVED_SELECTION_FEATHER_MIN,
    Math.min(SAVED_SELECTION_FEATHER_MAX, Math.round(featherPx)),
  );
}

export function clampSavedSelectionMorphPx(deltaPx: number): number {
  if (!Number.isFinite(deltaPx)) return 0;
  return Math.max(
    SAVED_SELECTION_MORPH_MIN,
    Math.min(SAVED_SELECTION_MORPH_MAX, Math.round(deltaPx)),
  );
}

export function isValidMaskDimensions(width: number, height: number): boolean {
  if (!Number.isInteger(width) || !Number.isInteger(height)) return false;
  if (width < 1 || height < 1) return false;
  if (width > SAVED_SELECTION_MAX_DIM || height > SAVED_SELECTION_MAX_DIM) return false;
  return width * height <= SAVED_SELECTION_MAX_PIXELS;
}

export function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function normalizeSavedSelectionNameKey(name: string): string {
  return name.trim().toLocaleLowerCase("ja");
}

/** 名前ルール検証: 制御文字は黙って削除せず拒否し、前後トリム後 1〜48 文字・重複なしを保証する。 */
export function validateSavedSelectionName(
  raw: string,
  existingNames: readonly string[],
  selfName?: string | null,
): SavedSelectionNameValidationResult {
  if (typeof raw !== "string") {
    return { ok: false, normalizedName: "", error: "チャンネル名は文字列で入力してください。" };
  }
  if (hasControlCharacter(raw)) {
    return {
      ok: false,
      normalizedName: "",
      error: "チャンネル名に制御文字（改行・タブ等）は使用できません。",
    };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: false, normalizedName: "", error: "チャンネル名を入力してください。" };
  }
  if (Array.from(trimmed).length > SAVED_SELECTION_NAME_MAX_LEN) {
    return {
      ok: false,
      normalizedName: "",
      error: `チャンネル名は ${SAVED_SELECTION_NAME_MAX_LEN} 文字以内で入力してください。`,
    };
  }
  const key = normalizeSavedSelectionNameKey(trimmed);
  const selfKey = selfName ? normalizeSavedSelectionNameKey(selfName) : null;
  if (selfKey !== null && key === selfKey) {
    return { ok: true, normalizedName: trimmed };
  }
  const isDuplicate = existingNames.some((item) => normalizeSavedSelectionNameKey(item) === key);
  if (isDuplicate) {
    return {
      ok: false,
      normalizedName: "",
      error: `同じ名前のチャンネル「${trimmed}」が既に存在します。`,
    };
  }
  return { ok: true, normalizedName: trimmed };
}

/** 可逆 RLE エンコード: `<count_b36>:<value_hex>` を `,` 区切りで連結する（`:` は base36 非重複区切り）。 */
export function encodeAlphaMaskRle(mask: Uint8Array): string {
  if (mask.length === 0) return "";
  const chunks: string[] = [];
  let i = 0;
  while (i < mask.length) {
    const val = mask[i];
    let run = 1;
    while (i + run < mask.length && mask[i + run] === val) {
      run += 1;
    }
    chunks.push(`${run.toString(36)}:${val.toString(16).padStart(2, "0")}`);
    i += run;
  }
  return chunks.join(",");
}

/** 可逆 RLE デコード: 期待画素数・上限・書式を厳密に検査し、不正データは `null` を返す。 */
export function decodeAlphaMaskRle(rle: string, expectedLength: number): Uint8Array | null {
  if (typeof rle !== "string") return null;
  if (!Number.isInteger(expectedLength) || expectedLength < 1) return null;
  if (expectedLength > SAVED_SELECTION_MAX_PIXELS) return null;
  if (rle.length === 0) return null;

  const out = new Uint8Array(expectedLength);
  let offset = 0;
  let pos = 0;
  const totalLen = rle.length;

  while (pos < totalLen) {
    const sepIdx = rle.indexOf(",", pos);
    const end = sepIdx === -1 ? totalLen : sepIdx;
    const token = rle.slice(pos, end);
    const colonIdx = token.indexOf(":");
    if (colonIdx <= 0 || colonIdx !== token.length - 3) {
      return null;
    }
    const countPart = token.slice(0, colonIdx);
    const hexPart = token.slice(colonIdx + 1);
    if (!/^[0-9a-z]+$/.test(countPart) || !/^[0-9a-fA-F]{2}$/.test(hexPart)) {
      return null;
    }
    const count = Number.parseInt(countPart, 36);
    if (
      !Number.isInteger(count) ||
      count < 1 ||
      count > MAX_RLE_RUN_LENGTH ||
      offset + count > expectedLength
    ) {
      return null;
    }
    const byteVal = Number.parseInt(hexPart, 16);
    out.fill(byteVal, offset, offset + count);
    offset += count;
    pos = sepIdx === -1 ? totalLen : sepIdx + 1;
    if (sepIdx !== -1 && pos >= totalLen) {
      return null;
    }
  }

  return offset === expectedLength ? out : null;
}

export function computeAlphaMaskBounds(
  mask: Uint8Array,
  width: number,
  height: number,
): SelectionBounds | null {
  if (!isValidMaskDimensions(width, height) || mask.length !== width * height) {
    return null;
  }
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (mask[row + x] > 0) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

export function computeAlphaMaskCoveragePct(mask: Uint8Array): number {
  if (mask.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < mask.length; i += 1) {
    sum += mask[i];
  }
  const pct = (sum / (mask.length * 255)) * 100;
  return Math.round(pct * 10) / 10;
}

export function invertAlphaMask(mask: Uint8Array): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) {
    out[i] = 255 - mask[i];
  }
  return out;
}

/** 1 パス水平＋垂直ボックスブラー（端画素クランプ）。 */
function boxBlurPass(
  src: Float32Array,
  width: number,
  height: number,
  radius: number,
): Float32Array {
  const temp = new Float32Array(src.length);
  const dst = new Float32Array(src.length);
  const win = radius * 2 + 1;

  // Horizontal
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let sum = 0;
    for (let k = -radius; k <= radius; k += 1) {
      const cx = Math.max(0, Math.min(width - 1, k));
      sum += src[row + cx];
    }
    for (let x = 0; x < width; x += 1) {
      temp[row + x] = sum / win;
      const outX = Math.max(0, Math.min(width - 1, x - radius));
      const inX = Math.max(0, Math.min(width - 1, x + radius + 1));
      sum += src[row + inX] - src[row + outX];
    }
  }

  // Vertical
  for (let x = 0; x < width; x += 1) {
    let sum = 0;
    for (let k = -radius; k <= radius; k += 1) {
      const cy = Math.max(0, Math.min(height - 1, k));
      sum += temp[cy * width + x];
    }
    for (let y = 0; y < height; y += 1) {
      dst[y * width + x] = sum / win;
      const outY = Math.max(0, Math.min(height - 1, y - radius));
      const inY = Math.max(0, Math.min(height - 1, y + radius + 1));
      sum += temp[inY * width + x] - temp[outY * width + x];
    }
  }

  return dst;
}

/** 決定論的 3 パス分離ボックスブラーによるぼかし処理（ガウシアン近似）。 */
export function featherAlphaMask(
  mask: Uint8Array,
  width: number,
  height: number,
  featherPx: number,
): Uint8Array {
  const radius = clampSavedSelectionFeatherPx(featherPx);
  if (radius === 0 || !isValidMaskDimensions(width, height) || mask.length !== width * height) {
    return new Uint8Array(mask);
  }
  let buf: Float32Array = new Float32Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) {
    buf[i] = mask[i];
  }
  buf = boxBlurPass(buf, width, height, radius);
  buf = boxBlurPass(buf, width, height, radius);
  buf = boxBlurPass(buf, width, height, radius);
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) {
    out[i] = clampByte(buf[i]);
  }
  return out;
}

/** 1D 単調デックによる O(N) 水平／垂直モルフォロジー膨張（+px）・収縮（-px）。 */
function morph1DMonotonicDeque(
  src: Uint8Array,
  dst: Uint8Array,
  offset: number,
  stride: number,
  length: number,
  radius: number,
  isExpand: boolean,
  deque: Int32Array,
): void {
  let head = 0;
  let tail = 0;
  const pushIdx = (idx: number) => {
    const val = src[offset + idx * stride];
    if (isExpand) {
      while (tail > head && src[offset + deque[tail - 1] * stride] <= val) {
        tail -= 1;
      }
    } else {
      while (tail > head && src[offset + deque[tail - 1] * stride] >= val) {
        tail -= 1;
      }
    }
    deque[tail] = idx;
    tail += 1;
  };

  const initEnd = Math.min(length - 1, radius);
  for (let i = 0; i <= initEnd; i += 1) {
    pushIdx(i);
  }
  for (let i = 0; i < length; i += 1) {
    const addIdx = i + radius;
    if (i > 0 && addIdx < length) {
      pushIdx(addIdx);
    }
    const minIdx = i - radius;
    while (head < tail && deque[head] < minIdx) {
      head += 1;
    }
    dst[offset + i * stride] = src[offset + deque[head] * stride];
  }
}

/** 分離 1D モルフォロジー膨張（+px）・収縮（-px）。O(W×H) 単調デックで 4K 解像度でも高速。 */
export function morphAlphaMask(
  mask: Uint8Array,
  width: number,
  height: number,
  deltaPx: number,
): Uint8Array {
  const clamped = clampSavedSelectionMorphPx(deltaPx);
  if (clamped === 0 || !isValidMaskDimensions(width, height) || mask.length !== width * height) {
    return new Uint8Array(mask);
  }
  const radius = Math.abs(clamped);
  const isExpand = clamped > 0;
  const temp = new Uint8Array(mask.length);
  const out = new Uint8Array(mask.length);
  const deque = new Int32Array(Math.max(width, height));

  for (let y = 0; y < height; y += 1) {
    morph1DMonotonicDeque(mask, temp, y * width, 1, width, radius, isExpand, deque);
  }
  for (let x = 0; x < width; x += 1) {
    morph1DMonotonicDeque(temp, out, x, width, height, radius, isExpand, deque);
  }
  return out;
}

/** 異寸法マスク同士を双線形補間でターゲット寸法へリサンプリングする。 */
export function resampleAlphaMaskBilinear(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): Uint8Array {
  if (srcW === dstW && srcH === dstH) {
    return new Uint8Array(src);
  }
  const out = new Uint8Array(dstW * dstH);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let y = 0; y < dstH; y += 1) {
    const sy = Math.max(0, Math.min(srcH - 1, (y + 0.5) * scaleY - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = sy - y0;
    const row0 = y0 * srcW;
    const row1 = y1 * srcW;
    const outRow = y * dstW;
    for (let x = 0; x < dstW; x += 1) {
      const sx = Math.max(0, Math.min(srcW - 1, (x + 0.5) * scaleX - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = sx - x0;
      const top = src[row0 + x0] * (1 - fx) + src[row0 + x1] * fx;
      const bot = src[row1 + x0] * (1 - fx) + src[row1 + x1] * fx;
      out[outRow + x] = clampByte(top * (1 - fy) + bot * fy);
    }
  }

  return out;
}

/** Photoshop 準拠の 4 種集合演算（演算前にぼかし・反転適用済み正規化配列へ展開したうえで適用）。 */
export function combineAlphaMasks(
  base: Uint8Array,
  incoming: Uint8Array,
  mode: SelectionCombineMode,
): Uint8Array {
  const len = Math.min(base.length, incoming.length);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    const b = base[i];
    const a = incoming[i];
    if (mode === "replace") {
      out[i] = a;
    } else if (mode === "add") {
      out[i] = b > a ? b : a;
    } else if (mode === "subtract") {
      out[i] = Math.round(b * (1 - a / 255));
    } else {
      out[i] = b < a ? b : a;
    }
  }
  return out;
}

/** `SelectionRegion` を正確な 8bit アルファマスクへラスタライズする。 */
export function rasterizeSelectionRegionToAlpha(
  region: SelectionRegion,
  width: number,
  height: number,
  inverted = false,
): Uint8Array {
  const safeW = Math.max(1, Math.min(SAVED_SELECTION_MAX_DIM, Math.round(width)));
  const safeH = Math.max(1, Math.min(SAVED_SELECTION_MAX_DIM, Math.round(height)));
  const raw = new Uint8Array(safeW * safeH);

  const rx0 = region.x;
  const ry0 = region.y;
  const rw = region.width;
  const rh = region.height;
  if (
    Number.isFinite(rx0) &&
    Number.isFinite(ry0) &&
    Number.isFinite(rw) &&
    Number.isFinite(rh) &&
    rw > 0 &&
    rh > 0
  ) {
    const shape: SelectionShape = region.shape === "ellipse" ? "ellipse" : "rect";
    const cx = rx0 + rw / 2;
    const cy = ry0 + rh / 2;
    const rx = rw / 2;
    const ry = rh / 2;

    for (let y = 0; y < safeH; y += 1) {
      const py = y + 0.5;
      const row = y * safeW;
      for (let x = 0; x < safeW; x += 1) {
        const px = x + 0.5;
        let inside = false;
        if (shape === "rect") {
          inside = px >= rx0 && px <= rx0 + rw && py >= ry0 && py <= ry0 + rh;
        } else {
          const nx = (px - cx) / rx;
          const ny = (py - cy) / ry;
          inside = nx * nx + ny * ny <= 1;
        }
        if (inside) {
          raw[row + x] = 255;
        }
      }
    }
  }

  const feathered = featherAlphaMask(raw, safeW, safeH, region.featherPx);
  return inverted ? invertAlphaMask(feathered) : feathered;
}

/** アルファマスクの連結行スキャンから `PhotoViewport` マーチングアンツ用 SVG パスを生成する。 */
export function buildSelectionSvgContourPath(
  mask: Uint8Array,
  width: number,
  height: number,
  threshold = 128,
): string {
  const bounds = computeAlphaMaskBounds(mask, width, height);
  if (!bounds) return "";

  const parts: string[] = [];
  const maxRects = 256;
  const stepY = Math.max(1, Math.ceil(bounds.height / maxRects));

  for (let y = bounds.y; y < bounds.y + bounds.height; y += stepY) {
    const bandH = Math.min(stepY, bounds.y + bounds.height - y);
    const row = y * width;
    let inRun = false;
    let runStart = 0;
    for (let x = bounds.x; x < bounds.x + bounds.width; x += 1) {
      const active = mask[row + x] >= threshold;
      if (active && !inRun) {
        inRun = true;
        runStart = x;
      } else if (!active && inRun) {
        inRun = false;
        parts.push(`M${runStart} ${y}H${x}V${y + bandH}H${runStart}Z`);
        if (parts.length >= 600) break;
      }
    }
    if (inRun && parts.length < 600) {
      parts.push(`M${runStart} ${y}H${bounds.x + bounds.width}V${y + bandH}H${runStart}Z`);
    }
    if (parts.length >= 600) {
      return `M${bounds.x} ${bounds.y}H${bounds.x + bounds.width}V${bounds.y + bounds.height}H${bounds.x}Z`;
    }
  }

  if (parts.length === 0) {
    return `M${bounds.x} ${bounds.y}H${bounds.x + bounds.width}V${bounds.y + bounds.height}H${bounds.x}Z`;
  }
  return parts.join(" ");
}

export function buildPathSelectionMaskFromAlpha(
  mask: Uint8Array,
  width: number,
  height: number,
  source: PathSelectionMaskState["source"] = "pen",
): PathSelectionMaskState | null {
  const bounds = computeAlphaMaskBounds(mask, width, height);
  if (!bounds) return null;
  return {
    source,
    width,
    height,
    featherPx: 0,
    fillRule: "evenodd",
    alphaMask: new Uint8Array(mask),
    svgPathD: buildSelectionSvgContourPath(mask, width, height),
    bounds,
  };
}

/** チャンネルの RLE マスクを生データ（ぼかし・反転適用前）として復元する。 */
export function decodeChannelRawAlpha(channel: SavedSelectionChannel): Uint8Array | null {
  if (!isValidMaskDimensions(channel.width, channel.height)) return null;
  return decodeAlphaMaskRle(channel.alphaMaskRle, channel.width * channel.height);
}

/** チャンネルのぼかし・反転を適用した実効 8bit アルファマスクをターゲット寸法で評価する。 */
export function computeEffectiveChannelAlpha(
  channel: SavedSelectionChannel,
  targetWidth?: number,
  targetHeight?: number,
): Uint8Array | null {
  const raw = decodeChannelRawAlpha(channel);
  if (!raw) return null;
  const feathered =
    channel.featherPx > 0
      ? featherAlphaMask(raw, channel.width, channel.height, channel.featherPx)
      : raw;
  const effective = channel.inverted ? invertAlphaMask(feathered) : feathered;

  if (
    targetWidth !== undefined &&
    targetHeight !== undefined &&
    (targetWidth !== channel.width || targetHeight !== channel.height)
  ) {
    if (!isValidMaskDimensions(targetWidth, targetHeight)) return null;
    return resampleAlphaMaskBilinear(
      effective,
      channel.width,
      channel.height,
      targetWidth,
      targetHeight,
    );
  }
  return effective;
}

/** 現在の選択状態（矩形／楕円・パス選択マスク・反転フラグ）を名前付きチャンネルとして生成する。 */
export function createSavedSelectionFromActive(input: {
  name: string;
  existingNames: readonly string[];
  selection: SelectionRegion | null;
  pathSelectionMask: PathSelectionMaskState | null;
  inverted: boolean;
  canvasWidth: number;
  canvasHeight: number;
  favorite?: boolean;
  id?: string;
  nowIso?: string;
}):
  | { readonly ok: true; readonly channel: SavedSelectionChannel }
  | { readonly ok: false; readonly error: string } {
  const nameResult = validateSavedSelectionName(input.name, input.existingNames);
  if (!nameResult.ok) {
    return { ok: false, error: nameResult.error ?? "チャンネル名が不正です。" };
  }
  if (!isValidMaskDimensions(input.canvasWidth, input.canvasHeight)) {
    return {
      ok: false,
      error: `キャンバス寸法が対応範囲外です（1〜${SAVED_SELECTION_MAX_DIM}px / 最大 4K UHD）。`,
    };
  }
  if (!input.selection && !input.pathSelectionMask) {
    return { ok: false, error: "保存する選択範囲がありません。" };
  }

  let baseAlpha: Uint8Array;
  let featherPx = 0;
  let width = input.canvasWidth;
  let height = input.canvasHeight;

  if (input.pathSelectionMask) {
    width = input.pathSelectionMask.width;
    height = input.pathSelectionMask.height;
    if (!isValidMaskDimensions(width, height)) {
      return { ok: false, error: "選択マスクの寸法が対応範囲外です。" };
    }
    if (input.pathSelectionMask.alphaMask.length !== width * height) {
      return { ok: false, error: "選択マスクのデータ長が寸法と一致しません。" };
    }
    // PathSelectionMaskState.alphaMask is already feathered by rasterizePathSelectionMask.
    baseAlpha = new Uint8Array(input.pathSelectionMask.alphaMask);
    featherPx = 0;
  } else if (input.selection) {
    baseAlpha = rasterizeSelectionRegionToAlpha(input.selection, width, height, false);
    featherPx = 0;
  } else {
    return { ok: false, error: "保存する選択範囲がありません。" };
  }

  const effectivePreview = input.inverted ? invertAlphaMask(baseAlpha) : baseAlpha;
  const bounds = computeAlphaMaskBounds(effectivePreview, width, height);
  if (!bounds) {
    return { ok: false, error: "選択範囲が空のため保存できません。" };
  }

  const now = input.nowIso ?? new Date().toISOString();
  const channel: SavedSelectionChannel = {
    id: input.id ?? nextChannelId(),
    name: nameResult.normalizedName,
    width,
    height,
    featherPx,
    inverted: Boolean(input.inverted),
    favorite: Boolean(input.favorite),
    bounds,
    coveragePct: computeAlphaMaskCoveragePct(effectivePreview),
    alphaMaskRle: encodeAlphaMaskRle(baseAlpha),
    createdAt: now,
    updatedAt: now,
  };
  return { ok: true, channel };
}

/** 既存チャンネルのマスクを正規化（ぼかし・反転を適用済み `featherPx=0, inverted=false`）して新しいチャンネルを返す。 */
export function buildChannelFromAlphaMask(input: {
  baseChannel: SavedSelectionChannel;
  alphaMask: Uint8Array;
  width: number;
  height: number;
  featherPx?: number;
  inverted?: boolean;
  nowIso?: string;
}): SavedSelectionChannel | null {
  if (!isValidMaskDimensions(input.width, input.height)) return null;
  if (input.alphaMask.length !== input.width * input.height) return null;

  const featherPx = clampSavedSelectionFeatherPx(input.featherPx ?? 0);
  const inverted = Boolean(input.inverted);
  const preview = inverted
    ? invertAlphaMask(
        featherPx > 0
          ? featherAlphaMask(input.alphaMask, input.width, input.height, featherPx)
          : input.alphaMask,
      )
    : featherPx > 0
      ? featherAlphaMask(input.alphaMask, input.width, input.height, featherPx)
      : input.alphaMask;
  const bounds = computeAlphaMaskBounds(preview, input.width, input.height);
  if (!bounds) {
    return {
      ...input.baseChannel,
      width: input.width,
      height: input.height,
      featherPx,
      inverted,
      bounds: { x: 0, y: 0, width: 0, height: 0 },
      coveragePct: 0,
      alphaMaskRle: encodeAlphaMaskRle(input.alphaMask),
      updatedAt: input.nowIso ?? new Date().toISOString(),
    };
  }
  return {
    ...input.baseChannel,
    width: input.width,
    height: input.height,
    featherPx,
    inverted,
    bounds,
    coveragePct: computeAlphaMaskCoveragePct(preview),
    alphaMaskRle: encodeAlphaMaskRle(input.alphaMask),
    updatedAt: input.nowIso ?? new Date().toISOString(),
  };
}

/** 現在の選択範囲と保存済みチャンネルを指定演算で合成し、空選択・同期済み SVG・外接矩形を返す。 */
export function evaluateChannelOperation(
  currentSelection: SelectionRegion | null,
  currentPathMask: PathSelectionMaskState | null,
  currentInverted: boolean,
  channel: SavedSelectionChannel,
  mode: SelectionCombineMode,
  canvasWidth: number,
  canvasHeight: number,
): SavedSelectionEvaluation | null {
  if (!isValidMaskDimensions(canvasWidth, canvasHeight)) return null;
  const incomingEffective = computeEffectiveChannelAlpha(channel, canvasWidth, canvasHeight);
  if (!incomingEffective) return null;

  let baseEffective: Uint8Array;
  if (mode === "replace") {
    baseEffective = new Uint8Array(canvasWidth * canvasHeight);
  } else if (currentPathMask) {
    if (
      !isValidMaskDimensions(currentPathMask.width, currentPathMask.height) ||
      currentPathMask.alphaMask.length !== currentPathMask.width * currentPathMask.height
    ) {
      return null;
    }
    // PathSelectionMaskState.alphaMask already contains its feather; avoid double-feathering.
    const raw =
      currentPathMask.width === canvasWidth && currentPathMask.height === canvasHeight
        ? new Uint8Array(currentPathMask.alphaMask)
        : resampleAlphaMaskBilinear(
            currentPathMask.alphaMask,
            currentPathMask.width,
            currentPathMask.height,
            canvasWidth,
            canvasHeight,
          );
    baseEffective = currentInverted ? invertAlphaMask(raw) : raw;
  } else if (currentSelection) {
    baseEffective = rasterizeSelectionRegionToAlpha(
      currentSelection,
      canvasWidth,
      canvasHeight,
      currentInverted,
    );
  } else {
    baseEffective = new Uint8Array(canvasWidth * canvasHeight);
  }

  const combined = combineAlphaMasks(baseEffective, incomingEffective, mode);
  const bounds = computeAlphaMaskBounds(combined, canvasWidth, canvasHeight);
  if (!bounds) {
    return {
      isEmpty: true,
      selection: null,
      pathSelectionMask: null,
      inverted: false,
      effectiveAlpha: combined,
      coveragePct: 0,
      bounds: null,
    };
  }

  const pathSelectionMask = buildPathSelectionMaskFromAlpha(combined, canvasWidth, canvasHeight);
  const selection: SelectionRegion = {
    shape: "rect",
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    featherPx: 0,
  };

  return {
    isEmpty: false,
    selection,
    pathSelectionMask,
    inverted: false,
    effectiveAlpha: combined,
    coveragePct: computeAlphaMaskCoveragePct(combined),
    bounds,
  };
}

/** チャンネルの実効アルファマスクをレイヤー RGBA バッファのアルファへ直接乗算する。 */
export function applySavedSelectionMaskToRgba(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  alphaMask: Uint8Array,
  maskWidth: number,
  maskHeight: number,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  if (width <= 0 || height <= 0 || alphaMask.length !== maskWidth * maskHeight) {
    return out;
  }
  const effective =
    maskWidth === width && maskHeight === height
      ? alphaMask
      : resampleAlphaMaskBilinear(alphaMask, maskWidth, maskHeight, width, height);
  const pixelCount = Math.min(effective.length, Math.floor(out.length / 4));
  for (let i = 0; i < pixelCount; i += 1) {
    const aIdx = i * 4 + 3;
    out[aIdx] = Math.round((out[aIdx] * effective[i]) / 255);
  }
  return out;
}

/** 一覧サムネイル用の白黒アルファ RGBA バッファを生成する。 */
export function renderAlphaThumbnailData(
  channel: SavedSelectionChannel,
  thumbWidth: number,
  thumbHeight: number,
): Uint8ClampedArray | null {
  if (thumbWidth < 1 || thumbHeight < 1) return null;
  const effective = computeEffectiveChannelAlpha(channel, thumbWidth, thumbHeight);
  if (!effective) return null;
  const rgba = new Uint8ClampedArray(thumbWidth * thumbHeight * 4);
  for (let i = 0; i < effective.length; i += 1) {
    const v = effective[i];
    const p = i * 4;
    rgba[p] = v;
    rgba[p + 1] = v;
    rgba[p + 2] = v;
    rgba[p + 3] = 255;
  }
  return rgba;
}

/** チャンネルをお気に入り先頭固定＋元順序維持で並べる。 */
export function sortSavedSelectionsWithFavoritesFirst(
  channels: readonly SavedSelectionChannel[],
): SavedSelectionChannel[] {
  const favs: SavedSelectionChannel[] = [];
  const rest: SavedSelectionChannel[] = [];
  for (const ch of channels) {
    if (ch.favorite) favs.push(ch);
    else rest.push(ch);
  }
  return [...favs, ...rest];
}

/** 非再帰で生 JSON 文字列の深さ・ノード数・危険キー・キー位置制御文字・オーバーフロー数値を検査する。 */
export function inspectSavedSelectionJsonStrict(
  rawJson: string,
): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  if (typeof rawJson !== "string" || rawJson.trim().length === 0) {
    return { ok: false, error: "JSON テキストが空です。" };
  }
  const byteLen = UTF8_ENCODER.encode(rawJson).byteLength;
  if (byteLen > SAVED_SELECTION_PACK_MAX_BYTES) {
    return {
      ok: false,
      error: `JSON サイズが上限（${SAVED_SELECTION_PACK_MAX_BYTES.toLocaleString("ja-JP")} bytes）を超えています。`,
    };
  }

  let i = 0;
  const len = rawJson.length;
  let nodes = 0;
  const stack: Array<{
    kind: "object" | "array";
    expect: "key_or_end" | "colon" | "value" | "comma_or_end";
  }> = [];

  const bumpNode = (): boolean => {
    nodes += 1;
    return nodes <= SAVED_SELECTION_PACK_MAX_NODES;
  };

  const skipWs = () => {
    while (i < len) {
      const c = rawJson.charCodeAt(i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) i += 1;
      else break;
    }
  };

  const readJsonString = (): { ok: true; value: string } | { ok: false; error: string } => {
    if (rawJson[i] !== '"') return { ok: false, error: "JSON 構文エラー: 文字列が必要です。" };
    i += 1;
    let out = "";
    while (i < len) {
      const ch = rawJson[i];
      const code = rawJson.charCodeAt(i);
      if (code <= 0x1f || code === 0x7f) {
        return { ok: false, error: "JSON 内に不正な制御文字が含まれています。" };
      }
      if (ch === '"') {
        i += 1;
        return { ok: true, value: out };
      }
      if (ch === "\\") {
        i += 1;
        if (i >= len) return { ok: false, error: "JSON 構文エラー: 不完全なエスケープ。" };
        const esc = rawJson[i];
        if (esc === '"' || esc === "\\" || esc === "/") out += esc;
        else if (esc === "b") out += "\b";
        else if (esc === "f") out += "\f";
        else if (esc === "n") out += "\n";
        else if (esc === "r") out += "\r";
        else if (esc === "t") out += "\t";
        else if (esc === "u") {
          const hex = rawJson.slice(i + 1, i + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            return { ok: false, error: "JSON 構文エラー: 不正な Unicode エスケープ。" };
          }
          out += String.fromCharCode(Number.parseInt(hex, 16));
          i += 4;
        } else {
          return { ok: false, error: "JSON 構文エラー: 未対応のエスケープ。" };
        }
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
    }
    return { ok: false, error: "JSON 構文エラー: 文字列が閉じていません。" };
  };

  const readNumber = (): { ok: true } | { ok: false; error: string } => {
    const start = i;
    if (rawJson[i] === "-") i += 1;
    while (i < len && rawJson[i] >= "0" && rawJson[i] <= "9") i += 1;
    if (i < len && rawJson[i] === ".") {
      i += 1;
      while (i < len && rawJson[i] >= "0" && rawJson[i] <= "9") i += 1;
    }
    if (i < len && (rawJson[i] === "e" || rawJson[i] === "E")) {
      i += 1;
      if (i < len && (rawJson[i] === "+" || rawJson[i] === "-")) i += 1;
      while (i < len && rawJson[i] >= "0" && rawJson[i] <= "9") i += 1;
    }
    const token = rawJson.slice(start, i);
    const num = Number(token);
    if (!Number.isFinite(num)) {
      return { ok: false, error: "JSON 内に非有限数値（オーバーフロー等）が含まれています。" };
    }
    return { ok: true };
  };

  const afterValue = () => {
    const top = stack[stack.length - 1];
    if (top) top.expect = "comma_or_end";
  };

  skipWs();
  let rootDone = false;

  while (true) {
    skipWs();
    if (stack.length === 0) {
      if (rootDone) break;
    } else {
      const top = stack[stack.length - 1];
      if (top.kind === "object") {
        if (top.expect === "key_or_end") {
          if (rawJson[i] === "}") {
            i += 1;
            stack.pop();
            afterValue();
            if (stack.length === 0) rootDone = true;
            continue;
          }
          const keyRes = readJsonString();
          if (!keyRes.ok) return keyRes;
          if (DANGEROUS_KEYS.has(keyRes.value)) {
            return {
              ok: false,
              error: `安全でないキー「${keyRes.value}」を含むため拒否しました。`,
            };
          }
          if (hasControlCharacter(keyRes.value)) {
            return { ok: false, error: "JSON キーに制御文字が含まれるため拒否しました。" };
          }
          top.expect = "colon";
          continue;
        }
        if (top.expect === "colon") {
          if (rawJson[i] !== ":") return { ok: false, error: "JSON 構文エラー: ':' が必要です。" };
          i += 1;
          top.expect = "value";
          continue;
        }
        if (top.expect === "comma_or_end") {
          if (rawJson[i] === ",") {
            i += 1;
            skipWs();
            if (rawJson[i] === "}") {
              return { ok: false, error: "JSON 構文エラー: 末尾カンマは許可されていません。" };
            }
            top.expect = "key_or_end";
            continue;
          }
          if (rawJson[i] === "}") {
            i += 1;
            stack.pop();
            afterValue();
            if (stack.length === 0) rootDone = true;
            continue;
          }
          return { ok: false, error: "JSON 構文エラー: ',' または '}' が必要です。" };
        }
      } else {
        if (top.expect === "value") {
          if (rawJson[i] === "]") {
            i += 1;
            stack.pop();
            afterValue();
            if (stack.length === 0) rootDone = true;
            continue;
          }
        } else if (top.expect === "comma_or_end") {
          if (rawJson[i] === ",") {
            i += 1;
            skipWs();
            if (rawJson[i] === "]") {
              return { ok: false, error: "JSON 構文エラー: 末尾カンマは許可されていません。" };
            }
            top.expect = "value";
            continue;
          }
          if (rawJson[i] === "]") {
            i += 1;
            stack.pop();
            afterValue();
            if (stack.length === 0) rootDone = true;
            continue;
          }
          return { ok: false, error: "JSON 構文エラー: ',' または ']' が必要です。" };
        }
      }
    }

    if (i >= len) return { ok: false, error: "JSON 構文エラー: 入力が途中で終了しました。" };
    if (!bumpNode()) {
      return {
        ok: false,
        error: `JSON ノード数が上限（${SAVED_SELECTION_PACK_MAX_NODES}）を超えています。`,
      };
    }

    const ch = rawJson[i];
    if (ch === "{") {
      if (stack.length + 1 > SAVED_SELECTION_PACK_MAX_DEPTH) {
        return {
          ok: false,
          error: `JSON ネスト深さが上限（${SAVED_SELECTION_PACK_MAX_DEPTH}）を超えています。`,
        };
      }
      i += 1;
      stack.push({ kind: "object", expect: "key_or_end" });
      continue;
    }
    if (ch === "[") {
      if (stack.length + 1 > SAVED_SELECTION_PACK_MAX_DEPTH) {
        return {
          ok: false,
          error: `JSON ネスト深さが上限（${SAVED_SELECTION_PACK_MAX_DEPTH}）を超えています。`,
        };
      }
      i += 1;
      stack.push({ kind: "array", expect: "value" });
      continue;
    }
    if (ch === '"') {
      const sRes = readJsonString();
      if (!sRes.ok) return sRes;
      afterValue();
      if (stack.length === 0) rootDone = true;
      continue;
    }
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const nRes = readNumber();
      if (!nRes.ok) return nRes;
      afterValue();
      if (stack.length === 0) rootDone = true;
      continue;
    }
    if (rawJson.startsWith("true", i)) {
      i += 4;
      afterValue();
      if (stack.length === 0) rootDone = true;
      continue;
    }
    if (rawJson.startsWith("false", i)) {
      i += 5;
      afterValue();
      if (stack.length === 0) rootDone = true;
      continue;
    }
    if (rawJson.startsWith("null", i)) {
      i += 4;
      afterValue();
      if (stack.length === 0) rootDone = true;
      continue;
    }
    return { ok: false, error: "JSON 構文エラー: 不正なトークンです。" };
  }

  skipWs();
  if (i !== len) {
    return { ok: false, error: "JSON 構文エラー: 末尾に余分なデータがあります。" };
  }
  return { ok: true };
}

/** 未知オブジェクトから `SavedSelectionChannel` を厳密検証して復元する（破損時は `null`）。 */
export function validateSavedSelectionChannelRecord(
  raw: unknown,
  fallbackId?: string,
): SavedSelectionChannel | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.name !== "string") return null;
  const nameRes = validateSavedSelectionName(obj.name, []);
  if (!nameRes.ok) return null;

  const width = obj.width;
  const height = obj.height;
  if (typeof width !== "number" || typeof height !== "number") return null;
  if (!isValidMaskDimensions(width, height)) return null;

  const featherPx = obj.featherPx;
  if (
    typeof featherPx !== "number" ||
    !Number.isFinite(featherPx) ||
    featherPx < SAVED_SELECTION_FEATHER_MIN ||
    featherPx > SAVED_SELECTION_FEATHER_MAX
  ) {
    return null;
  }
  if (typeof obj.inverted !== "boolean") return null;
  const favorite = typeof obj.favorite === "boolean" ? obj.favorite : false;

  if (typeof obj.alphaMaskRle !== "string") return null;
  const decoded = decodeAlphaMaskRle(obj.alphaMaskRle, width * height);
  if (!decoded) return null;

  const rawBounds = obj.bounds;
  if (!rawBounds || typeof rawBounds !== "object" || Array.isArray(rawBounds)) return null;
  const b = rawBounds as Record<string, unknown>;
  if (
    typeof b.x !== "number" ||
    typeof b.y !== "number" ||
    typeof b.width !== "number" ||
    typeof b.height !== "number" ||
    !Number.isInteger(b.x) ||
    !Number.isInteger(b.y) ||
    !Number.isInteger(b.width) ||
    !Number.isInteger(b.height) ||
    b.x < 0 ||
    b.y < 0 ||
    b.width < 0 ||
    b.height < 0 ||
    b.x + b.width > width ||
    b.y + b.height > height
  ) {
    return null;
  }

  const effective = computeEffectiveChannelAlpha({
    id: "tmp",
    name: nameRes.normalizedName,
    width,
    height,
    featherPx: Math.round(featherPx),
    inverted: obj.inverted,
    favorite,
    bounds: { x: b.x, y: b.y, width: b.width, height: b.height },
    coveragePct: 0,
    alphaMaskRle: obj.alphaMaskRle,
    createdAt: "",
    updatedAt: "",
  });
  if (!effective) return null;

  const computedBounds = computeAlphaMaskBounds(effective, width, height) ?? {
    x: 0,
    y: 0,
    width: 0,
    height: 0,
  };
  const coveragePct = computeAlphaMaskCoveragePct(effective);
  const now = new Date().toISOString();
  const id =
    typeof obj.id === "string" && obj.id.trim().length > 0 && !hasControlCharacter(obj.id)
      ? obj.id.trim().slice(0, 64)
      : (fallbackId ?? nextChannelId());
  const createdAt =
    typeof obj.createdAt === "string" && obj.createdAt.length > 0 ? obj.createdAt : now;
  const updatedAt =
    typeof obj.updatedAt === "string" && obj.updatedAt.length > 0 ? obj.updatedAt : now;

  return {
    id,
    name: nameRes.normalizedName,
    width,
    height,
    featherPx: Math.round(featherPx),
    inverted: obj.inverted,
    favorite,
    bounds: computedBounds,
    coveragePct,
    alphaMaskRle: obj.alphaMaskRle,
    createdAt,
    updatedAt,
  };
}

export function generateUniqueSavedSelectionName(
  baseName: string,
  existingNames: readonly string[],
): string {
  const keys = new Set(existingNames.map(normalizeSavedSelectionNameKey));
  const codePoints = Array.from(baseName.trim());
  const cleanBase = codePoints.slice(0, Math.max(1, SAVED_SELECTION_NAME_MAX_LEN - 6)).join("");
  for (let n = 2; n <= 999; n += 1) {
    const candidate = `${cleanBase}_${n}`;
    if (
      Array.from(candidate).length <= SAVED_SELECTION_NAME_MAX_LEN &&
      !keys.has(normalizeSavedSelectionNameKey(candidate))
    ) {
      return candidate;
    }
  }
  return `${codePoints.slice(0, 20).join("")}_${Date.now().toString(36)}`;
}

export function exportSavedSelectionsPackJson(
  channels: readonly SavedSelectionChannel[],
): SavedSelectionPackExportResult {
  const payload = {
    format: SAVED_SELECTION_PACK_FORMAT,
    version: SAVED_SELECTION_PACK_VERSION,
    exportedAt: new Date().toISOString(),
    channels,
  };
  const json = JSON.stringify(payload, null, 2);
  if (UTF8_ENCODER.encode(json).byteLength > SAVED_SELECTION_PACK_MAX_BYTES) {
    return {
      ok: false,
      count: 0,
      error: "書き出しサイズが上限（1 MiB）を超えました。チャンネル数を減らしてください。",
    };
  }
  return { ok: true, json, count: channels.length };
}

export function importSavedSelectionsPackJson(
  rawJson: string,
  existingChannels: readonly SavedSelectionChannel[],
  duplicateMode: SavedSelectionDuplicateMode,
): SavedSelectionPackImportResult {
  const emptyFail = (error: string): SavedSelectionPackImportResult => ({
    ok: false,
    error,
    channels: existingChannels,
    added: 0,
    overwritten: 0,
    renamed: 0,
    skipped: 0,
    rejected: 0,
  });

  const structural = inspectSavedSelectionJsonStrict(rawJson);
  if (!structural.ok) return emptyFail(structural.error);

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return emptyFail("JSON の解析に失敗しました。");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return emptyFail("パック形式が不正です（オブジェクトが必要です）。");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== SAVED_SELECTION_PACK_FORMAT || obj.version !== SAVED_SELECTION_PACK_VERSION) {
    return emptyFail("対応していない保存済み選択範囲パック形式またはバージョンです。");
  }
  if (!Array.isArray(obj.channels)) {
    return emptyFail("パック内の channels 配列が見つかりません。");
  }
  if (obj.channels.length === 0) {
    return emptyFail("パック内に保存済みチャンネルが 0 件のため読み込めません。");
  }

  const validIncoming: SavedSelectionChannel[] = [];
  const seenPackNames = new Set<string>();
  let rejected = 0;

  for (const item of obj.channels) {
    const validated = validateSavedSelectionChannelRecord(item);
    if (!validated) {
      rejected += 1;
      continue;
    }
    const key = normalizeSavedSelectionNameKey(validated.name);
    if (seenPackNames.has(key)) {
      return emptyFail(
        `パック内に同じ名前のチャンネル「${validated.name}」が重複しているため拒否しました。`,
      );
    }
    seenPackNames.add(key);
    validIncoming.push(validated);
  }

  if (validIncoming.length === 0) {
    return {
      ...emptyFail("有効なチャンネルが 0 件のため読み込みを中止しました。"),
      rejected,
    };
  }

  const nextList = [...existingChannels];
  let added = 0;
  let overwritten = 0;
  let renamed = 0;
  let skipped = 0;

  for (const incoming of validIncoming) {
    const key = normalizeSavedSelectionNameKey(incoming.name);
    const existingIdx = nextList.findIndex((c) => normalizeSavedSelectionNameKey(c.name) === key);
    if (existingIdx === -1) {
      if (nextList.length >= SAVED_SELECTION_MAX_CHANNELS) {
        rejected += 1;
        continue;
      }
      nextList.push({ ...incoming, id: nextChannelId() });
      added += 1;
      continue;
    }
    if (duplicateMode === "skip") {
      skipped += 1;
    } else if (duplicateMode === "overwrite") {
      nextList[existingIdx] = {
        ...incoming,
        id: nextList[existingIdx].id,
        updatedAt: new Date().toISOString(),
      };
      overwritten += 1;
    } else {
      if (nextList.length >= SAVED_SELECTION_MAX_CHANNELS) {
        rejected += 1;
        continue;
      }
      const uniqueName = generateUniqueSavedSelectionName(
        incoming.name,
        nextList.map((c) => c.name),
      );
      nextList.push({
        ...incoming,
        id: nextChannelId(),
        name: uniqueName,
      });
      renamed += 1;
    }
  }

  if (added === 0 && overwritten === 0 && renamed === 0 && skipped === 0 && rejected > 0) {
    return {
      ...emptyFail(
        `保存上限（${SAVED_SELECTION_MAX_CHANNELS} 件）または不正データにより全件拒否されました。`,
      ),
      rejected,
    };
  }

  return {
    ok: true,
    channels: sortSavedSelectionsWithFavoritesFirst(nextList),
    added,
    overwritten,
    renamed,
    skipped,
    rejected,
  };
}
