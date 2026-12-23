import type { CelSheetLayerItem } from "./celTimesheetStore";
import { resolveVisibleCellAtFrame } from "./celTimesheetStore";

export const CEL_LIGHTTABLE_PACK_SCHEMA = "shitateya.cel-lighttable-pack";
export const CEL_LIGHTTABLE_PACK_VERSION = 1;
export const CEL_LIGHTTABLE_STORE_SCHEMA = "shitateya.cel-lighttable-store";
export const CEL_LIGHTTABLE_STORE_VERSION = 1;
export const CEL_LIGHTTABLE_STORAGE_KEY = "shitateya.cel_lighttable.v1";
export const CSV_UTF8_BOM = "\uFEFF";

export const MAX_LT_PACK_BYTES = 1_048_576; // 1 MiB
export const MAX_LT_PACK_NODES = 10_000;
export const MAX_LT_STORAGE_BYTES = 4_194_304; // 4 MiB
export const MAX_LT_STORAGE_NODES = 100_000;
export const MAX_LT_JSON_DEPTH = 16;

export const MAX_LT_PINS = 12;
export const MAX_LT_LABEL_LEN = 60;
export const MIN_LT_ONION_RANGE = 0;
export const MAX_LT_ONION_RANGE = 8;
export const MIN_LT_OPACITY = 5;
export const MAX_LT_OPACITY = 100;
export const MIN_LT_PIN_OPACITY = 0;
export const MAX_LT_PIN_OPACITY = 100;
export const MIN_LT_OFFSET = -400;
export const MAX_LT_OFFSET = 400;
export const MIN_LT_ROTATION = -180;
export const MAX_LT_ROTATION = 180;
export const MIN_LT_SCALE = 25;
export const MAX_LT_SCALE = 300;
export const MIN_LT_FLIPBOOK_FPS = 2;
export const MAX_LT_FLIPBOOK_FPS = 24;

export type OnionDecayCurve = "linear" | "exponential";
export type OnionFilterMode = "all" | "keyframes";
export type PinTintRole = "prev" | "next" | "neutral";
export type FlipbookMode = "pingpong" | "roll";
export type ArcSnapRatio = 0.3333333333333333 | 0.5 | 0.6666666666666666;

export const ARC_SNAP_OPTIONS: ReadonlyArray<{
  readonly id: "one-third" | "half" | "two-thirds";
  readonly label: string;
  readonly ratio: number;
}> = [
  { id: "one-third", label: "1/3", ratio: 1 / 3 },
  { id: "half", label: "1/2", ratio: 1 / 2 },
  { id: "two-thirds", label: "2/3", ratio: 2 / 3 },
];

export interface OnionSkinSettings {
  readonly enabled: boolean;
  readonly beforeCount: number;
  readonly afterCount: number;
  readonly baseOpacityPct: number;
  readonly decayCurve: OnionDecayCurve;
  readonly filterMode: OnionFilterMode;
  readonly loopWrap: boolean;
  readonly tintEnabled: boolean;
  readonly flipbookMode: FlipbookMode;
  readonly flipbookFps: number;
}

export interface LightTablePin {
  readonly pinId: string;
  readonly sourceFrame: number; // 0-indexed internally, displayed 1-indexed
  readonly label: string;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly rotationDeg: number;
  readonly scalePct: number;
  readonly opacityPct: number;
  readonly tintRole: PinTintRole;
  readonly visible: boolean;
  readonly locked: boolean;
}

export interface LightTableProjectData {
  readonly settings: OnionSkinSettings;
  readonly pins: readonly LightTablePin[];
  readonly selectedPinId: string | null;
}

export interface OnionSkinLayerSample {
  readonly sourceFrame: number;
  readonly direction: "prev" | "next";
  readonly signedDelta: number;
  readonly distance: number;
  readonly opacityPct: number;
  readonly tintRole: "prev" | "next" | "neutral";
  readonly cellsSummary: string;
  readonly layerCells: ReadonlyArray<{
    readonly layerId: string;
    readonly layerName: string;
    readonly cellKey: string | null;
    readonly label: string;
    readonly hold: boolean;
  }>;
  readonly isKeyframe: boolean;
}

export interface ArcSnapResult {
  readonly ratio: number;
  readonly sourceFrame: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly rotationDeg: number;
  readonly scalePct: number;
  readonly opacityPct: number;
  readonly controlX: number;
  readonly controlY: number;
}

export interface FlipbookStep {
  readonly stepIndex: number;
  readonly kind: "pin" | "current";
  readonly pinId: string | null;
  readonly sourceFrame: number;
  readonly label: string;
  readonly tintRole: PinTintRole | "current";
  readonly offsetX: number;
  readonly offsetY: number;
  readonly rotationDeg: number;
  readonly scalePct: number;
  readonly opacityPct: number;
}

export interface SafeJsonScanLimits {
  readonly maxBytes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
}

export const PACK_SCAN_LIMITS: SafeJsonScanLimits = {
  maxBytes: MAX_LT_PACK_BYTES,
  maxNodes: MAX_LT_PACK_NODES,
  maxDepth: MAX_LT_JSON_DEPTH,
};

export const STORAGE_SCAN_LIMITS: SafeJsonScanLimits = {
  maxBytes: MAX_LT_STORAGE_BYTES,
  maxNodes: MAX_LT_STORAGE_NODES,
  maxDepth: MAX_LT_JSON_DEPTH,
};

export const EXPORT_SVG_PALETTE = {
  background: "#181B22",
  grid: "#2B3140",
  border: "#3B4354",
  textPrimary: "#E6E8EC",
  textSecondary: "#B0B6C2",
  prev: "#38BDF8",
  next: "#F59E0B",
  current: "#3FB97A",
  neutral: "#CBD5E1",
  arcGuide: "#A78BFA",
} as const;

const POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const STABLE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const TEXT_ENCODER = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return TEXT_ENCODER.encode(text).length;
}

export function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

export function createDefaultOnionSkinSettings(): OnionSkinSettings {
  return {
    enabled: true,
    beforeCount: 2,
    afterCount: 2,
    baseOpacityPct: 60,
    decayCurve: "linear",
    filterMode: "all",
    loopWrap: false,
    tintEnabled: true,
    flipbookMode: "pingpong",
    flipbookFps: 6,
  };
}

export function createDefaultLightTableProjectData(): LightTableProjectData {
  return {
    settings: createDefaultOnionSkinSettings(),
    pins: [],
    selectedPinId: null,
  };
}

export function normalizeLightTableProjectId(rawProjectId?: string | null): string {
  const trimmed = rawProjectId?.trim() ?? "";
  return trimmed.length > 0 ? trimmed : "default";
}

function roundTo(val: number, digits: number): number {
  if (!Number.isFinite(val)) return 0;
  const f = 10 ** digits;
  const out = Math.round(val * f) / f;
  return Object.is(out, -0) ? 0 : out;
}

export function fmtFinite(val: number, digits = 1): string {
  if (!Number.isFinite(val)) return "—";
  return roundTo(val, digits).toFixed(digits).replace(/\.0+$/, "");
}

/**
 * 減衰カーブ計算。
 * range ∈ [1..8], distance ∈ [1..range] において常に単調減少かつ
 * exponential (0.45^d) <= linear (1 - d/(range+1)) が成立する。
 */
export function computeOnionOpacityPct(
  distance: number,
  maxRange: number,
  baseOpacityPct: number,
  curve: OnionDecayCurve,
): number {
  if (
    !Number.isFinite(distance) ||
    !Number.isFinite(maxRange) ||
    !Number.isFinite(baseOpacityPct)
  ) {
    return 0;
  }
  if (distance <= 0 || maxRange <= 0 || baseOpacityPct <= 0) return 0;
  const clampedBase = Math.max(0, Math.min(100, baseOpacityPct));
  const raw =
    curve === "exponential"
      ? clampedBase * 0.45 ** distance
      : clampedBase * Math.max(0, 1 - distance / (maxRange + 1));
  return Math.max(0, roundTo(raw, 1));
}

/**
 * 全レイヤーを通じて「非空セルの露出区間開始コマ」を原画変化点として抽出する。
 */
export function extractKeyframeFrames(
  layers: readonly CelSheetLayerItem[],
  totalFrames: number,
): Set<number> {
  const keyframes = new Set<number>();
  if (!Number.isFinite(totalFrames) || totalFrames <= 0) return keyframes;
  const limit = Math.floor(totalFrames);
  for (const layer of layers) {
    for (const run of layer.exposures) {
      if (run.cellKey !== null && Number.isInteger(run.startFrame)) {
        if (run.startFrame >= 0 && run.startFrame < limit) {
          keyframes.add(run.startFrame);
        }
      }
    }
  }
  return keyframes;
}

function summarizeLayerCells(
  layers: readonly CelSheetLayerItem[],
  sourceFrame: number,
): {
  layerCells: OnionSkinLayerSample["layerCells"];
  cellsSummary: string;
  hasAnyCell: boolean;
} {
  const layerCells: Array<{
    layerId: string;
    layerName: string;
    cellKey: string | null;
    label: string;
    hold: boolean;
  }> = [];
  const parts: string[] = [];
  let hasAnyCell = false;
  for (const layer of layers) {
    const info = resolveVisibleCellAtFrame(layer, sourceFrame);
    layerCells.push({
      layerId: layer.id,
      layerName: layer.name,
      cellKey: info.cellKey,
      label: info.label,
      hold: info.hold,
    });
    if (info.cellKey !== null) {
      hasAnyCell = true;
      parts.push(`${layer.name}:${info.label}`);
    }
  }
  return {
    layerCells,
    cellsSummary: parts.length > 0 ? parts.join(" / ") : "空セル",
    hasAnyCell,
  };
}

export function computeOnionSkinLayers(
  layers: readonly CelSheetLayerItem[],
  totalFrames: number,
  centerSourceFrame: number,
  settings: OnionSkinSettings,
): OnionSkinLayerSample[] {
  if (!settings.enabled || !Number.isFinite(totalFrames) || totalFrames <= 0) return [];
  const limit = Math.floor(totalFrames);
  const center = Math.max(0, Math.min(limit - 1, Math.floor(centerSourceFrame)));
  const keyframes =
    settings.filterMode === "keyframes" ? extractKeyframeFrames(layers, limit) : null;

  const byFrame = new Map<number, OnionSkinLayerSample>();

  const consider = (direction: "prev" | "next", d: number, maxRange: number) => {
    const signed = direction === "prev" ? -d : d;
    let candidate = center + signed;
    if (settings.loopWrap) {
      candidate = ((candidate % limit) + limit) % limit;
    } else if (candidate < 0 || candidate >= limit) {
      return;
    }
    if (candidate === center) return;

    const existing = byFrame.get(candidate);
    if (existing && existing.distance <= d) return;

    const isKeyframe = keyframes
      ? keyframes.has(candidate)
      : extractIsKeyframeAt(layers, candidate);
    const { layerCells, cellsSummary, hasAnyCell } = summarizeLayerCells(layers, candidate);
    if (settings.filterMode === "keyframes") {
      if (!isKeyframe || !hasAnyCell) return;
    }

    const opacityPct = computeOnionOpacityPct(
      d,
      maxRange,
      settings.baseOpacityPct,
      settings.decayCurve,
    );
    if (opacityPct <= 0) return;

    byFrame.set(candidate, {
      sourceFrame: candidate,
      direction,
      signedDelta: signed,
      distance: d,
      opacityPct,
      tintRole: settings.tintEnabled ? direction : "neutral",
      cellsSummary,
      layerCells,
      isKeyframe,
    });
  };

  for (let d = 1; d <= settings.beforeCount; d += 1) {
    consider("prev", d, settings.beforeCount);
  }
  for (let d = 1; d <= settings.afterCount; d += 1) {
    consider("next", d, settings.afterCount);
  }

  // Farther frames first so nearer frames layer cleanly on top.
  return Array.from(byFrame.values()).sort((a, b) => {
    if (b.distance !== a.distance) return b.distance - a.distance;
    return a.direction === "prev" ? -1 : 1;
  });
}

function extractIsKeyframeAt(layers: readonly CelSheetLayerItem[], sourceFrame: number): boolean {
  for (const layer of layers) {
    for (const run of layer.exposures) {
      if (run.cellKey !== null && run.startFrame === sourceFrame) return true;
    }
  }
  return false;
}

/** 最短円弧方向で回転角（[-180, 180]）を補間する。 */
export function interpolateShortestRotationDeg(
  fromDeg: number,
  toDeg: number,
  ratio: number,
): number {
  if (!Number.isFinite(fromDeg) || !Number.isFinite(toDeg) || !Number.isFinite(ratio)) {
    return 0;
  }
  const delta = ((((toDeg - fromDeg + 540) % 360) + 360) % 360) - 180;
  let result = fromDeg + delta * ratio;
  while (result > 180) result -= 360;
  while (result < -180) result += 360;
  return roundTo(result, 1);
}

export function computeArcSnap(
  pinA: LightTablePin,
  pinB: LightTablePin,
  ratio: number,
  totalFrames: number,
): { ok: true; data: ArcSnapResult } | { ok: false; error: string } {
  if (pinA.pinId === pinB.pinId) {
    return { ok: false, error: "中間軌跡の始点と終点には異なるピンを選択してください。" };
  }
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) {
    return { ok: false, error: "補間比率は 0 より大きく 1 未満の有限値で指定してください。" };
  }
  if (!Number.isFinite(totalFrames) || totalFrames <= 0) {
    return { ok: false, error: "総コマ数は正の有限値で指定してください。" };
  }
  const fields = [
    pinA.sourceFrame,
    pinB.sourceFrame,
    pinA.offsetX,
    pinB.offsetX,
    pinA.offsetY,
    pinB.offsetY,
    pinA.rotationDeg,
    pinB.rotationDeg,
    pinA.scalePct,
    pinB.scalePct,
    pinA.opacityPct,
    pinB.opacityPct,
  ];
  if (fields.some((n) => !Number.isFinite(n))) {
    return { ok: false, error: "ピンの座標または変形値に不正な数値が含まれています。" };
  }
  const maxFrame = Math.max(0, Math.floor(totalFrames) - 1);
  const rawFrame = Math.round(pinA.sourceFrame + (pinB.sourceFrame - pinA.sourceFrame) * ratio);
  const sourceFrame = Math.max(0, Math.min(maxFrame, rawFrame));
  const offsetX = Math.max(
    MIN_LT_OFFSET,
    Math.min(MAX_LT_OFFSET, roundTo(pinA.offsetX + (pinB.offsetX - pinA.offsetX) * ratio, 1)),
  );
  const offsetY = Math.max(
    MIN_LT_OFFSET,
    Math.min(MAX_LT_OFFSET, roundTo(pinA.offsetY + (pinB.offsetY - pinA.offsetY) * ratio, 1)),
  );
  const rotationDeg = interpolateShortestRotationDeg(pinA.rotationDeg, pinB.rotationDeg, ratio);
  const scalePct = Math.max(
    MIN_LT_SCALE,
    Math.min(MAX_LT_SCALE, roundTo(pinA.scalePct + (pinB.scalePct - pinA.scalePct) * ratio, 1)),
  );
  const opacityPct = Math.max(
    MIN_LT_PIN_OPACITY,
    Math.min(
      MAX_LT_PIN_OPACITY,
      roundTo(pinA.opacityPct + (pinB.opacityPct - pinA.opacityPct) * ratio, 1),
    ),
  );

  // Subtle perpendicular arc control point for visual arc guide
  const midX = (pinA.offsetX + pinB.offsetX) / 2;
  const midY = (pinA.offsetY + pinB.offsetY) / 2;
  const dx = pinB.offsetX - pinA.offsetX;
  const dy = pinB.offsetY - pinA.offsetY;
  const dist = Math.hypot(dx, dy);
  const lift = Math.min(36, dist * 0.14);
  const controlX = dist > 0.001 ? roundTo(midX - (dy / dist) * lift, 1) : roundTo(midX, 1);
  const controlY = dist > 0.001 ? roundTo(midY + (dx / dist) * lift, 1) : roundTo(midY - 12, 1);

  return {
    ok: true,
    data: {
      ratio,
      sourceFrame,
      offsetX,
      offsetY,
      rotationDeg,
      scalePct,
      opacityPct,
      controlX,
      controlY,
    },
  };
}

/**
 * 表示中かつ範囲内のピンを sourceFrame 昇順（同コマは登録順）に並べ、
 * 現在作業コマと統合したパラパラめくりシーケンスを生成する。
 */
export function buildFlipbookSequence(
  pins: readonly LightTablePin[],
  currentSourceFrame: number,
  totalFrames: number,
  mode: FlipbookMode,
): FlipbookStep[] {
  const limit = Number.isFinite(totalFrames) && totalFrames > 0 ? Math.floor(totalFrames) : 0;
  if (limit === 0) return [];
  const safeCurrent = Math.max(0, Math.min(limit - 1, Math.floor(currentSourceFrame)));

  const visibleInRange = pins
    .map((pin, idx) => ({ pin, idx }))
    .filter(
      ({ pin }) =>
        pin.visible &&
        Number.isInteger(pin.sourceFrame) &&
        pin.sourceFrame >= 0 &&
        pin.sourceFrame < limit,
    )
    .sort((a, b) => {
      if (a.pin.sourceFrame !== b.pin.sourceFrame) return a.pin.sourceFrame - b.pin.sourceFrame;
      return a.idx - b.idx;
    });

  const combined: Array<Omit<FlipbookStep, "stepIndex">> = [];
  let insertedCurrent = false;

  const pushCurrent = () => {
    combined.push({
      kind: "current",
      pinId: null,
      sourceFrame: safeCurrent,
      label: `現在（コマ ${safeCurrent + 1}）`,
      tintRole: "current",
      offsetX: 0,
      offsetY: 0,
      rotationDeg: 0,
      scalePct: 100,
      opacityPct: 100,
    });
    insertedCurrent = true;
  };

  for (const { pin } of visibleInRange) {
    if (!insertedCurrent && safeCurrent <= pin.sourceFrame) {
      pushCurrent();
    }
    combined.push({
      kind: "pin",
      pinId: pin.pinId,
      sourceFrame: pin.sourceFrame,
      label: pin.label || `コマ ${pin.sourceFrame + 1}`,
      tintRole: pin.tintRole,
      offsetX: pin.offsetX,
      offsetY: pin.offsetY,
      rotationDeg: pin.rotationDeg,
      scalePct: pin.scalePct,
      opacityPct: pin.opacityPct,
    });
  }
  if (!insertedCurrent) pushCurrent();

  const expanded =
    mode === "pingpong" && combined.length >= 3
      ? [...combined, ...combined.slice(1, -1).reverse()]
      : combined;

  return expanded.map((item, stepIndex) => ({ ...item, stepIndex }));
}

// =========================================================================
// Strict Raw JSON Scanner (Single-pack vs Storage Envelope)
// =========================================================================

interface ScannerState {
  readonly text: string;
  pos: number;
  nodes: number;
  readonly maxNodes: number;
  readonly maxDepth: number;
  readonly stopAtTopLevelProjectKey?: string | null;
}

export interface JsonScanResult {
  readonly ok: true;
  readonly data: unknown;
  readonly nodeCount: number;
}

export interface JsonScanError {
  readonly ok: false;
  readonly error: string;
}

function skipWs(s: ScannerState): void {
  while (s.pos < s.text.length) {
    const ch = s.text.charCodeAt(s.pos);
    if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) s.pos += 1;
    else break;
  }
}

function isHexDigit(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66)
  );
}

function parseJsonStringStrict(s: ScannerState, isKey: boolean): string {
  if (s.text.charCodeAt(s.pos) !== 0x22) throw new Error("文字列の構文が不正です");
  s.pos += 1;
  let out = "";
  while (s.pos < s.text.length) {
    const ch = s.text.charCodeAt(s.pos);
    if (ch === 0x22) {
      s.pos += 1;
      if (isKey && POLLUTION_KEYS.has(out)) {
        throw new Error(`禁止されたキー（${out}）が含まれています`);
      }
      if (hasControlChars(out)) {
        throw new Error("制御文字を含む文字列は許可されていません");
      }
      if (hasLoneSurrogate(out)) {
        throw new Error("不正なサロゲート文字が含まれています");
      }
      return out;
    }
    if (ch < 0x20 || ch === 0x7f) {
      throw new Error("制御文字を含む文字列は許可されていません");
    }
    if (ch >= 0xd800 && ch <= 0xdbff) {
      const next = s.text.charCodeAt(s.pos + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        throw new Error("不正なサロゲート文字が含まれています");
      }
      out += s.text.slice(s.pos, s.pos + 2);
      s.pos += 2;
      continue;
    }
    if (ch >= 0xdc00 && ch <= 0xdfff) {
      throw new Error("不正なサロゲート文字が含まれています");
    }
    if (ch === 0x5c) {
      s.pos += 1;
      if (s.pos >= s.text.length) throw new Error("エスケープが途中で終了しています");
      const esc = s.text.charCodeAt(s.pos);
      s.pos += 1;
      switch (esc) {
        case 0x22:
          out += '"';
          break;
        case 0x5c:
          out += "\\";
          break;
        case 0x2f:
          out += "/";
          break;
        case 0x62:
          throw new Error("制御文字エスケープは許可されていません");
        case 0x66:
          throw new Error("制御文字エスケープは許可されていません");
        case 0x6e:
          throw new Error("制御文字エスケープは許可されていません");
        case 0x72:
          throw new Error("制御文字エスケープは許可されていません");
        case 0x74:
          throw new Error("制御文字エスケープは許可されていません");
        case 0x75: {
          if (s.pos + 4 > s.text.length) throw new Error("Unicode エスケープが不正です");
          const hex = s.text.slice(s.pos, s.pos + 4);
          for (let i = 0; i < 4; i += 1) {
            if (!isHexDigit(hex.charCodeAt(i))) throw new Error("Unicode エスケープが不正です");
          }
          const code = Number.parseInt(hex, 16);
          s.pos += 4;
          if (code >= 0xd800 && code <= 0xdbff) {
            // Must be followed by \uDC00..\uDFFF
            if (
              s.pos + 6 > s.text.length ||
              s.text.charCodeAt(s.pos) !== 0x5c ||
              s.text.charCodeAt(s.pos + 1) !== 0x75
            ) {
              throw new Error("孤立サロゲート（\\uXXXX）は許可されていません");
            }
            const lowHex = s.text.slice(s.pos + 2, s.pos + 6);
            for (let i = 0; i < 4; i += 1) {
              if (!isHexDigit(lowHex.charCodeAt(i))) {
                throw new Error("Unicode エスケープが不正です");
              }
            }
            const lowCode = Number.parseInt(lowHex, 16);
            if (lowCode < 0xdc00 || lowCode > 0xdfff) {
              throw new Error("孤立サロゲート（\\uXXXX）は許可されていません");
            }
            out += String.fromCharCode(code, lowCode);
            s.pos += 6;
          } else if (code >= 0xdc00 && code <= 0xdfff) {
            throw new Error("孤立サロゲート（\\uXXXX）は許可されていません");
          } else if (code < 0x20 || code === 0x7f) {
            throw new Error("制御文字エスケープ（\\uXXXX）は許可されていません");
          } else {
            out += String.fromCharCode(code);
          }
          break;
        }
        default:
          throw new Error("不正なエスケープ文字です");
      }
    } else {
      out += s.text[s.pos];
      s.pos += 1;
    }
  }
  throw new Error("文字列が閉じられていません");
}

function parseJsonNumberStrict(s: ScannerState): number {
  const start = s.pos;
  if (s.text.charCodeAt(s.pos) === 0x2d) s.pos += 1;
  if (s.pos >= s.text.length) throw new Error("数値が不正です");
  const first = s.text.charCodeAt(s.pos);
  if (first === 0x30) {
    s.pos += 1;
  } else if (first >= 0x31 && first <= 0x39) {
    while (s.pos < s.text.length) {
      const c = s.text.charCodeAt(s.pos);
      if (c >= 0x30 && c <= 0x39) s.pos += 1;
      else break;
    }
  } else {
    throw new Error("数値が不正です");
  }
  if (s.pos < s.text.length && s.text.charCodeAt(s.pos) === 0x2e) {
    s.pos += 1;
    let digits = 0;
    while (s.pos < s.text.length) {
      const c = s.text.charCodeAt(s.pos);
      if (c >= 0x30 && c <= 0x39) {
        s.pos += 1;
        digits += 1;
      } else break;
    }
    if (digits === 0) throw new Error("小数の構文が不正です");
  }
  if (
    s.pos < s.text.length &&
    (s.text.charCodeAt(s.pos) === 0x65 || s.text.charCodeAt(s.pos) === 0x45)
  ) {
    s.pos += 1;
    if (
      s.pos < s.text.length &&
      (s.text.charCodeAt(s.pos) === 0x2b || s.text.charCodeAt(s.pos) === 0x2d)
    ) {
      s.pos += 1;
    }
    let digits = 0;
    while (s.pos < s.text.length) {
      const c = s.text.charCodeAt(s.pos);
      if (c >= 0x30 && c <= 0x39) {
        s.pos += 1;
        digits += 1;
      } else break;
    }
    if (digits === 0) throw new Error("指数表記の構文が不正です");
  }
  const num = Number(s.text.slice(start, s.pos));
  if (!Number.isFinite(num)) throw new Error("非有限数（Infinity / NaN）は許可されていません");
  return num;
}

function parseJsonValueStrict(s: ScannerState, depth: number): unknown {
  s.nodes += 1;
  if (s.nodes > s.maxNodes) throw new Error("JSON ノード数が上限を超えています");
  skipWs(s);
  if (s.pos >= s.text.length) throw new Error("JSON が途中で終了しています");
  const ch = s.text.charCodeAt(s.pos);
  if (ch === 0x7b) {
    if (depth + 1 > s.maxDepth) throw new Error("JSON の入れ子深さが上限を超えています");
    s.pos += 1;
    const obj: Record<string, unknown> = Object.create(null);
    const seen = new Set<string>();
    skipWs(s);
    if (s.pos < s.text.length && s.text.charCodeAt(s.pos) === 0x7d) {
      s.pos += 1;
      return obj;
    }
    while (true) {
      skipWs(s);
      const key = parseJsonStringStrict(s, true);
      if (seen.has(key)) {
        throw new Error(`重複したキー（${key}）が含まれています`);
      }
      seen.add(key);
      skipWs(s);
      if (s.text.charCodeAt(s.pos) !== 0x3a) throw new Error("コロン（:）が不足しています");
      s.pos += 1;
      obj[key] = parseJsonValueStrict(s, depth + 1);
      skipWs(s);
      const sep = s.text.charCodeAt(s.pos);
      if (sep === 0x2c) {
        s.pos += 1;
        continue;
      }
      if (sep === 0x7d) {
        s.pos += 1;
        return obj;
      }
      throw new Error("オブジェクトの構文が不正です");
    }
  }
  if (ch === 0x5b) {
    if (depth + 1 > s.maxDepth) throw new Error("JSON の入れ子深さが上限を超えています");
    s.pos += 1;
    const arr: unknown[] = [];
    skipWs(s);
    if (s.pos < s.text.length && s.text.charCodeAt(s.pos) === 0x5d) {
      s.pos += 1;
      return arr;
    }
    while (true) {
      arr.push(parseJsonValueStrict(s, depth + 1));
      skipWs(s);
      const sep = s.text.charCodeAt(s.pos);
      if (sep === 0x2c) {
        s.pos += 1;
        continue;
      }
      if (sep === 0x5d) {
        s.pos += 1;
        return arr;
      }
      throw new Error("配列の構文が不正です");
    }
  }
  if (ch === 0x22) return parseJsonStringStrict(s, false);
  if (ch === 0x74 && s.text.startsWith("true", s.pos)) {
    s.pos += 4;
    return true;
  }
  if (ch === 0x66 && s.text.startsWith("false", s.pos)) {
    s.pos += 5;
    return false;
  }
  if (ch === 0x6e && s.text.startsWith("null", s.pos)) {
    s.pos += 4;
    return null;
  }
  if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
    return parseJsonNumberStrict(s);
  }
  throw new Error("不正な JSON 値が含まれています");
}

export function scanSafeJsonRaw(
  raw: string,
  limits: SafeJsonScanLimits = PACK_SCAN_LIMITS,
): JsonScanResult | JsonScanError {
  if (typeof raw !== "string") return { ok: false, error: "JSON テキストが文字列ではありません。" };
  if (raw.trim().length === 0) return { ok: false, error: "JSON テキストが空です。" };
  if (utf8ByteLength(raw) > limits.maxBytes) {
    return {
      ok: false,
      error: `JSON サイズが上限（${limits.maxBytes.toLocaleString("en-US")} B）を超えています。`,
    };
  }
  const s: ScannerState = {
    text: raw,
    pos: 0,
    nodes: 0,
    maxNodes: limits.maxNodes,
    maxDepth: limits.maxDepth,
  };
  try {
    skipWs(s);
    if (s.text.charCodeAt(s.pos) !== 0x7b) {
      return { ok: false, error: "JSON のルートはオブジェクトである必要があります。" };
    }
    const data = parseJsonValueStrict(s, 0);
    skipWs(s);
    if (s.pos !== s.text.length) {
      return { ok: false, error: "JSON 末尾に余分な文字が含まれています。" };
    }
    return { ok: true, data, nodeCount: s.nodes };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "JSON の解析に失敗しました。",
    };
  }
}

export interface StorageEnvelopeProjectScan {
  readonly rawSlice: string;
  readonly valid: boolean;
  readonly data?: LightTableProjectData;
  readonly error?: string;
}

export interface StorageEnvelopeScanResult {
  readonly envelopeOk: boolean;
  readonly envelopeError?: string;
  readonly projects: Map<string, StorageEnvelopeProjectScan>;
}

/**
 * 文字列トークンをデコードしつつ raw スライス境界を返す。
 * 正当なサロゲートペア（絵文字等）は許可し、孤立サロゲート・汚染キー・制御文字のみ polluted とする。
 */
function scanRawKeyForIsolation(s: ScannerState): { key: string; polluted: boolean } {
  if (s.text.charCodeAt(s.pos) !== 0x22) throw new Error("キーの構文が不正です");
  s.pos += 1;
  let out = "";
  let polluted = false;
  while (s.pos < s.text.length) {
    const ch = s.text.charCodeAt(s.pos);
    if (ch === 0x22) {
      s.pos += 1;
      if (POLLUTION_KEYS.has(out) || hasControlChars(out) || hasLoneSurrogate(out)) {
        polluted = true;
      }
      return { key: out, polluted };
    }
    if (ch >= 0xd800 && ch <= 0xdbff) {
      const next = s.text.charCodeAt(s.pos + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += s.text.slice(s.pos, s.pos + 2);
        s.pos += 2;
        continue;
      }
      polluted = true;
      out += s.text[s.pos];
      s.pos += 1;
      continue;
    }
    if (ch >= 0xdc00 && ch <= 0xdfff) {
      polluted = true;
      out += s.text[s.pos];
      s.pos += 1;
      continue;
    }
    if (ch === 0x5c) {
      s.pos += 1;
      if (s.pos >= s.text.length) throw new Error("キーが途中で終了しています");
      const esc = s.text.charCodeAt(s.pos);
      s.pos += 1;
      if (esc === 0x75) {
        const hex = s.text.slice(s.pos, s.pos + 4);
        if (hex.length !== 4 || !/^[0-9A-Fa-f]{4}$/.test(hex)) {
          throw new Error("Unicode エスケープが不正です");
        }
        const code = Number.parseInt(hex, 16);
        s.pos += 4;
        if (code >= 0xd800 && code <= 0xdbff) {
          if (
            s.pos + 6 <= s.text.length &&
            s.text.charCodeAt(s.pos) === 0x5c &&
            s.text.charCodeAt(s.pos + 1) === 0x75
          ) {
            const lowHex = s.text.slice(s.pos + 2, s.pos + 6);
            if (/^[0-9A-Fa-f]{4}$/.test(lowHex)) {
              const lowCode = Number.parseInt(lowHex, 16);
              if (lowCode >= 0xdc00 && lowCode <= 0xdfff) {
                out += String.fromCharCode(code, lowCode);
                s.pos += 6;
                continue;
              }
            }
          }
          polluted = true;
          out += String.fromCharCode(code);
        } else if (code >= 0xdc00 && code <= 0xdfff) {
          polluted = true;
          out += String.fromCharCode(code);
        } else if (code < 0x20 || code === 0x7f) {
          polluted = true;
          out += String.fromCharCode(code);
        } else {
          out += String.fromCharCode(code);
        }
      } else if (esc === 0x22) out += '"';
      else if (esc === 0x5c) out += "\\";
      else if (esc === 0x2f) out += "/";
      else {
        polluted = true;
        out += String.fromCharCode(esc);
      }
    } else {
      if (ch < 0x20 || ch === 0x7f) polluted = true;
      out += s.text[s.pos];
      s.pos += 1;
    }
  }
  throw new Error("キーが閉じられていません");
}

function skipRawJsonValue(s: ScannerState, depth: number): void {
  s.nodes += 1;
  if (s.nodes > s.maxNodes) {
    throw new Error("保存データ合算ノード数が上限を超えています");
  }
  skipWs(s);
  if (s.pos >= s.text.length) throw new Error("JSON が途中で終了しています");
  const ch = s.text.charCodeAt(s.pos);
  if (ch === 0x7b || ch === 0x5b) {
    if (depth + 1 > s.maxDepth) throw new Error("JSON の入れ子深さが上限を超えています");
    const close = ch === 0x7b ? 0x7d : 0x5d;
    s.pos += 1;
    skipWs(s);
    if (s.text.charCodeAt(s.pos) === close) {
      s.pos += 1;
      return;
    }
    while (true) {
      skipWs(s);
      if (ch === 0x7b) {
        scanRawKeyForIsolation(s);
        skipWs(s);
        if (s.text.charCodeAt(s.pos) !== 0x3a) throw new Error("コロンが不足しています");
        s.pos += 1;
      }
      skipRawJsonValue(s, depth + 1);
      skipWs(s);
      const sep = s.text.charCodeAt(s.pos);
      if (sep === 0x2c) {
        s.pos += 1;
        continue;
      }
      if (sep === close) {
        s.pos += 1;
        return;
      }
      throw new Error("JSON 構文が不正です");
    }
  }
  if (ch === 0x22) {
    s.pos += 1;
    while (s.pos < s.text.length) {
      const c = s.text.charCodeAt(s.pos);
      if (c === 0x5c) {
        s.pos += 2;
        continue;
      }
      if (c === 0x22) {
        s.pos += 1;
        return;
      }
      s.pos += 1;
    }
    throw new Error("文字列が閉じられていません");
  }
  // Primitive token: must be non-empty!
  const start = s.pos;
  while (s.pos < s.text.length) {
    const c = s.text.charCodeAt(s.pos);
    if (
      c === 0x2c ||
      c === 0x7d ||
      c === 0x5d ||
      c === 0x20 ||
      c === 0x09 ||
      c === 0x0a ||
      c === 0x0d
    ) {
      break;
    }
    s.pos += 1;
  }
  if (s.pos === start) {
    throw new Error("空の JSON 値が含まれています");
  }
}

/**
 * ストレージ全体の合算上限（4 MiB / 100,000 nodes / 深さ 16）を検証しつつ、
 * 1 作品のみ汚染キー・不正スキーマで破損している場合は作品単位で隔離し、正常作品を保持する。
 */
export function scanStorageEnvelopeSafety(raw: string): StorageEnvelopeScanResult {
  const projects = new Map<string, StorageEnvelopeProjectScan>();
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { envelopeOk: false, envelopeError: "保存データが空です。", projects };
  }
  if (utf8ByteLength(raw) > STORAGE_SCAN_LIMITS.maxBytes) {
    return {
      envelopeOk: false,
      envelopeError: `保存データ合算サイズが上限（${STORAGE_SCAN_LIMITS.maxBytes.toLocaleString("en-US")} B）を超えています。`,
      projects,
    };
  }

  // First try fast strict full-envelope scan
  const full = scanSafeJsonRaw(raw, STORAGE_SCAN_LIMITS);
  if (full.ok) {
    const root = full.data as Record<string, unknown>;
    if (
      root.schema !== CEL_LIGHTTABLE_STORE_SCHEMA ||
      root.version !== CEL_LIGHTTABLE_STORE_VERSION ||
      typeof root.projects !== "object" ||
      root.projects === null ||
      Array.isArray(root.projects) ||
      Object.keys(root).some((k) => k !== "schema" && k !== "version" && k !== "projects")
    ) {
      return {
        envelopeOk: false,
        envelopeError: "保存データの形式（schema/version/projects）が不正です。",
        projects,
      };
    }
    const projMap = root.projects as Record<string, unknown>;
    for (const key of Object.keys(projMap)) {
      const val = validateLightTableProjectData(projMap[key]);
      if (val.ok) {
        projects.set(key, {
          rawSlice: JSON.stringify(projMap[key]),
          valid: true,
          data: val.data,
        });
      } else {
        projects.set(key, {
          rawSlice: JSON.stringify(projMap[key]),
          valid: false,
          error: val.error,
        });
      }
    }
    return { envelopeOk: true, projects };
  }

  // Fallback: isolate individual corrupted projects inside an otherwise valid envelope
  try {
    const s: ScannerState = {
      text: raw,
      pos: 0,
      nodes: 0,
      maxNodes: STORAGE_SCAN_LIMITS.maxNodes,
      maxDepth: STORAGE_SCAN_LIMITS.maxDepth,
    };
    skipWs(s);
    if (s.text.charCodeAt(s.pos) !== 0x7b) {
      return { envelopeOk: false, envelopeError: full.error, projects };
    }
    s.pos += 1;
    let schemaVal: unknown;
    let versionVal: unknown;
    let sawProjects = false;
    const topSeen = new Set<string>();
    const rawProjectSlices = new Map<string, { slice: string; nodeCount: number }>();

    skipWs(s);
    if (s.text.charCodeAt(s.pos) === 0x7d) {
      return { envelopeOk: false, envelopeError: full.error, projects };
    }
    while (true) {
      skipWs(s);
      const { key, polluted } = scanRawKeyForIsolation(s);
      if (polluted || topSeen.has(key)) {
        return { envelopeOk: false, envelopeError: full.error, projects };
      }
      topSeen.add(key);
      skipWs(s);
      if (s.text.charCodeAt(s.pos) !== 0x3a) {
        return { envelopeOk: false, envelopeError: full.error, projects };
      }
      s.pos += 1;
      skipWs(s);

      if (key === "projects") {
        sawProjects = true;
        if (s.text.charCodeAt(s.pos) !== 0x7b) {
          return { envelopeOk: false, envelopeError: full.error, projects };
        }
        s.pos += 1;
        skipWs(s);
        if (s.text.charCodeAt(s.pos) !== 0x7d) {
          while (true) {
            skipWs(s);
            const pKeyInfo = scanRawKeyForIsolation(s);
            // Direct pollution or duplicate key under `projects` compromises the whole envelope!
            if (pKeyInfo.polluted || rawProjectSlices.has(pKeyInfo.key)) {
              return {
                envelopeOk: false,
                envelopeError: "保存データに汚染キーまたは重複した作品キーが含まれています。",
                projects: new Map(),
              };
            }
            skipWs(s);
            if (s.text.charCodeAt(s.pos) !== 0x3a) {
              return { envelopeOk: false, envelopeError: full.error, projects };
            }
            s.pos += 1;
            skipWs(s);
            const start = s.pos;
            const beforeNodes = s.nodes;
            skipRawJsonValue(s, 2);
            const slice = s.text.slice(start, s.pos);
            rawProjectSlices.set(pKeyInfo.key, {
              slice,
              nodeCount: s.nodes - beforeNodes,
            });
            skipWs(s);
            const pSep = s.text.charCodeAt(s.pos);
            if (pSep === 0x2c) {
              s.pos += 1;
              continue;
            }
            if (pSep === 0x7d) {
              s.pos += 1;
              break;
            }
            return { envelopeOk: false, envelopeError: full.error, projects };
          }
        } else {
          s.pos += 1;
        }
      } else if (key === "schema" || key === "version") {
        const start = s.pos;
        skipRawJsonValue(s, 1);
        const slice = s.text.slice(start, s.pos);
        if (key === "schema") schemaVal = JSON.parse(slice);
        if (key === "version") versionVal = JSON.parse(slice);
      } else {
        // Reject unknown top-level keys inside the envelope fallback!
        return {
          envelopeOk: false,
          envelopeError: "保存データに未知のルートキーが含まれています。",
          projects: new Map(),
        };
      }

      skipWs(s);
      const sep = s.text.charCodeAt(s.pos);
      if (sep === 0x2c) {
        s.pos += 1;
        continue;
      }
      if (sep === 0x7d) {
        s.pos += 1;
        break;
      }
      return { envelopeOk: false, envelopeError: full.error, projects };
    }
    skipWs(s);
    if (
      s.pos !== s.text.length ||
      !sawProjects ||
      schemaVal !== CEL_LIGHTTABLE_STORE_SCHEMA ||
      versionVal !== CEL_LIGHTTABLE_STORE_VERSION
    ) {
      return { envelopeOk: false, envelopeError: full.error, projects };
    }

    let totalNodes = 2;
    for (const [pKey, info] of rawProjectSlices.entries()) {
      totalNodes += info.nodeCount;
      if (totalNodes > STORAGE_SCAN_LIMITS.maxNodes) {
        return {
          envelopeOk: false,
          envelopeError: "保存データ合算ノード数が上限を超えています。",
          projects: new Map(),
        };
      }
      const subScan = scanSafeJsonRaw(info.slice, {
        maxBytes: STORAGE_SCAN_LIMITS.maxBytes,
        maxNodes: STORAGE_SCAN_LIMITS.maxNodes,
        maxDepth: STORAGE_SCAN_LIMITS.maxDepth - 2,
      });
      if (!subScan.ok) {
        projects.set(pKey, {
          rawSlice: info.slice,
          valid: false,
          error: subScan.error,
        });
        continue;
      }
      const val = validateLightTableProjectData(subScan.data);
      if (!val.ok) {
        projects.set(pKey, { rawSlice: info.slice, valid: false, error: val.error });
      } else {
        projects.set(pKey, { rawSlice: info.slice, valid: true, data: val.data });
      }
    }
    return { envelopeOk: true, projects };
  } catch {
    return { envelopeOk: false, envelopeError: full.error, projects };
  }
}

// =========================================================================
// Schema Validation
// =========================================================================

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function validateFiniteRange(
  v: unknown,
  min: number,
  max: number,
  label: string,
  requireInt = false,
): { ok: true; data: number } | { ok: false; error: string } {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    return { ok: false, error: `${label}は有限の数値で指定してください。` };
  }
  if (requireInt && !Number.isInteger(v)) {
    return { ok: false, error: `${label}は整数で指定してください。` };
  }
  if (v < min || v > max) {
    return { ok: false, error: `${label}は ${min}〜${max} の範囲で指定してください。` };
  }
  return { ok: true, data: v };
}

export function validateOnionSkinSettings(
  raw: unknown,
): { ok: true; data: OnionSkinSettings } | { ok: false; error: string } {
  if (!isRecord(raw)) {
    return { ok: false, error: "オニオンスキン設定の形式が不正です。" };
  }
  if (typeof raw.enabled !== "boolean") return { ok: false, error: "enabled が不正です。" };
  if (typeof raw.loopWrap !== "boolean") return { ok: false, error: "loopWrap が不正です。" };
  if (typeof raw.tintEnabled !== "boolean") return { ok: false, error: "tintEnabled が不正です。" };

  const before = validateFiniteRange(
    raw.beforeCount,
    MIN_LT_ONION_RANGE,
    MAX_LT_ONION_RANGE,
    "前コマ数",
    true,
  );
  if (!before.ok) return before;
  const after = validateFiniteRange(
    raw.afterCount,
    MIN_LT_ONION_RANGE,
    MAX_LT_ONION_RANGE,
    "後コマ数",
    true,
  );
  if (!after.ok) return after;
  const baseOpacity = validateFiniteRange(
    raw.baseOpacityPct,
    MIN_LT_OPACITY,
    MAX_LT_OPACITY,
    "基本透過率",
  );
  if (!baseOpacity.ok) return baseOpacity;
  const fps = validateFiniteRange(
    raw.flipbookFps,
    MIN_LT_FLIPBOOK_FPS,
    MAX_LT_FLIPBOOK_FPS,
    "パラパラFPS",
    true,
  );
  if (!fps.ok) return fps;

  if (raw.decayCurve !== "linear" && raw.decayCurve !== "exponential") {
    return { ok: false, error: "減衰カーブが不正です。" };
  }
  if (raw.filterMode !== "all" && raw.filterMode !== "keyframes") {
    return { ok: false, error: "抽出モードが不正です。" };
  }
  if (raw.flipbookMode !== "pingpong" && raw.flipbookMode !== "roll") {
    return { ok: false, error: "パラパラ再生方式が不正です。" };
  }

  return {
    ok: true,
    data: {
      enabled: raw.enabled,
      beforeCount: before.data,
      afterCount: after.data,
      baseOpacityPct: roundTo(baseOpacity.data, 1),
      decayCurve: raw.decayCurve,
      filterMode: raw.filterMode,
      loopWrap: raw.loopWrap,
      tintEnabled: raw.tintEnabled,
      flipbookMode: raw.flipbookMode,
      flipbookFps: fps.data,
    },
  };
}

export function validateLightTablePin(
  raw: unknown,
): { ok: true; data: LightTablePin } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: "ピン留め項目の形式が不正です。" };
  if (typeof raw.pinId !== "string" || !STABLE_ID_RE.test(raw.pinId)) {
    return { ok: false, error: "ピン ID の形式が不正です。" };
  }
  if (
    typeof raw.sourceFrame !== "number" ||
    !Number.isInteger(raw.sourceFrame) ||
    raw.sourceFrame < 0 ||
    raw.sourceFrame > 100_000
  ) {
    return { ok: false, error: "ピンのコマ番号が不正です。" };
  }
  if (typeof raw.label !== "string")
    return { ok: false, error: "ピンラベルが文字列ではありません。" };
  const label = raw.label.trim();
  if (label.length === 0 || label.length > MAX_LT_LABEL_LEN || hasControlChars(label)) {
    return {
      ok: false,
      error: `ピンラベルは制御文字なしの 1〜${MAX_LT_LABEL_LEN} 文字で指定してください。`,
    };
  }
  if (hasLoneSurrogate(label)) {
    return { ok: false, error: "ピンラベルに不正なサロゲート文字が含まれています。" };
  }

  const offsetX = validateFiniteRange(raw.offsetX, MIN_LT_OFFSET, MAX_LT_OFFSET, "X オフセット");
  if (!offsetX.ok) return offsetX;
  const offsetY = validateFiniteRange(raw.offsetY, MIN_LT_OFFSET, MAX_LT_OFFSET, "Y オフセット");
  if (!offsetY.ok) return offsetY;
  const rotationDeg = validateFiniteRange(
    raw.rotationDeg,
    MIN_LT_ROTATION,
    MAX_LT_ROTATION,
    "回転角",
  );
  if (!rotationDeg.ok) return rotationDeg;
  const scalePct = validateFiniteRange(raw.scalePct, MIN_LT_SCALE, MAX_LT_SCALE, "拡縮率");
  if (!scalePct.ok) return scalePct;
  const opacityPct = validateFiniteRange(
    raw.opacityPct,
    MIN_LT_PIN_OPACITY,
    MAX_LT_PIN_OPACITY,
    "不透明度",
  );
  if (!opacityPct.ok) return opacityPct;

  if (raw.tintRole !== "prev" && raw.tintRole !== "next" && raw.tintRole !== "neutral") {
    return { ok: false, error: "ピンの色分け役割が不正です。" };
  }
  if (typeof raw.visible !== "boolean") return { ok: false, error: "visible が不正です。" };
  if (typeof raw.locked !== "boolean") return { ok: false, error: "locked が不正です。" };

  return {
    ok: true,
    data: {
      pinId: raw.pinId,
      sourceFrame: raw.sourceFrame,
      label,
      offsetX: roundTo(offsetX.data, 1),
      offsetY: roundTo(offsetY.data, 1),
      rotationDeg: roundTo(rotationDeg.data, 1),
      scalePct: roundTo(scalePct.data, 1),
      opacityPct: roundTo(opacityPct.data, 1),
      tintRole: raw.tintRole,
      visible: raw.visible,
      locked: raw.locked,
    },
  };
}

export function validateLightTableProjectData(
  raw: unknown,
): { ok: true; data: LightTableProjectData } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: "ライトテーブルデータの形式が不正です。" };
  const settingsRes = validateOnionSkinSettings(raw.settings);
  if (!settingsRes.ok) return settingsRes;
  if (!Array.isArray(raw.pins)) return { ok: false, error: "pins が配列ではありません。" };
  if (raw.pins.length > MAX_LT_PINS) {
    return { ok: false, error: `ピン留め件数が上限（${MAX_LT_PINS} 件）を超えています。` };
  }
  const seenIds = new Set<string>();
  const pins: LightTablePin[] = [];
  for (const item of raw.pins) {
    const pRes = validateLightTablePin(item);
    if (!pRes.ok) return pRes;
    if (seenIds.has(pRes.data.pinId)) {
      return { ok: false, error: `重複したピン ID（${pRes.data.pinId}）が含まれています。` };
    }
    seenIds.add(pRes.data.pinId);
    pins.push(pRes.data);
  }
  const selectedPinId =
    typeof raw.selectedPinId === "string" && seenIds.has(raw.selectedPinId)
      ? raw.selectedPinId
      : (pins[0]?.pinId ?? null);

  return {
    ok: true,
    data: {
      settings: settingsRes.data,
      pins,
      selectedPinId,
    },
  };
}

export function importLightTablePackJson(
  raw: string,
): { ok: true; data: LightTableProjectData } | { ok: false; error: string } {
  const scan = scanSafeJsonRaw(raw, PACK_SCAN_LIMITS);
  if (!scan.ok) return scan;
  if (!isRecord(scan.data)) {
    return { ok: false, error: "パックデータのルートはオブジェクトである必要があります。" };
  }
  const rec = scan.data;
  if (rec.schema !== CEL_LIGHTTABLE_PACK_SCHEMA) {
    return { ok: false, error: "スキーマ識別子が一致しません。" };
  }
  if (rec.version !== CEL_LIGHTTABLE_PACK_VERSION) {
    return { ok: false, error: "対応していないパックバージョンです。" };
  }
  return validateLightTableProjectData({
    settings: rec.settings,
    pins: rec.pins,
    selectedPinId: rec.selectedPinId,
  });
}

// =========================================================================
// Sanitization & Exporters (JSON / CSV / Markdown / SVG)
// =========================================================================

const FILE_URI_WITH_SPACES_RE =
  /file:\/\/(?:localhost)?\/(?:[^\r\n"'<>]*?\.(?:json|csv|md|svg|png|jpg|jpeg|webp|avif|psd|xdts|sht|txt))(?=$|[\s"'<>),;。、）」』】！？：；])/gi;
const FILE_URI_GENERIC_RE = /file:\/\/(?:localhost)?\/[^\s"'<>),;]+/gi;
const UNC_PATH_RE = /\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9._$-]+(?:\\[^\s"'<>),;]+)*/g;
const WIN_DRIVE_PATH_RE = /[A-Za-z]:\\(?:[^\s"'<>),;\\]+\\)*[^\s"'<>),;\\]*/g;
const UNIX_ABS_PATH_RE =
  /(^|[\s([{"'`:=,;])(\/(?:Users|home|var|tmp|opt|etc|private|Volumes|mnt|media|root)(?:\/[^\s"'<>),;]+)+)/g;

/**
 * ローカル絶対パス（file://localhost・スペース含有 file:///・UNC・Win/Unix 絶対パス）を除去する。
 * 後続の通常文や「1/2」「2026/12/24」などの分数・日付は誤削除しない。
 */
export function stripLocalPaths(input: string): string {
  let out = input;
  out = out.replace(FILE_URI_WITH_SPACES_RE, "[local-path]");
  out = out.replace(FILE_URI_GENERIC_RE, "[local-path]");
  out = out.replace(UNC_PATH_RE, "[local-path]");
  out = out.replace(WIN_DRIVE_PATH_RE, "[local-path]");
  out = out.replace(UNIX_ABS_PATH_RE, (_m, lead: string) => `${lead}[local-path]`);
  return out;
}

function isCsvFormulaLeading(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    const code = value.charCodeAt(i);
    if (ch === "\uFEFF" || /\s/.test(ch) || code < 0x20 || code === 0x7f) {
      continue;
    }
    return ch === "=" || ch === "+" || ch === "-" || ch === "@";
  }
  return false;
}

function escapeCsvTextCell(raw: string): string {
  const cleaned = stripLocalPaths(raw).replace(/\uFEFF/g, "");
  const neutralized = isCsvFormulaLeading(cleaned) ? `'${cleaned}` : cleaned;
  const escaped = neutralized.replaceAll('"', '""');
  return `"${escaped}"`;
}

function formatCsvNumberCell(val: number): string {
  if (!Number.isFinite(val)) return "";
  return String(roundTo(val, 1));
}

function stripControlChars(input: string, replaceWith: string, allowTabNewline = false): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    const isAllowedWs = allowTabNewline && (code === 0x09 || code === 0x0a || code === 0x0d);
    if (!isAllowedWs && (code < 0x20 || code === 0x7f)) {
      out += replaceWith;
    } else {
      out += input[i];
    }
  }
  return out;
}

function escapeMarkdownSinglePass(raw: string): string {
  const cleaned = stripControlChars(stripLocalPaths(raw), " ", false);
  return cleaned.replace(/[\\`*_{}[\]()#+\-.!|<>]/g, (m) => `\\${m}`);
}

function escapeXmlSinglePass(raw: string): string {
  const cleaned = stripControlChars(stripLocalPaths(raw), "", true);
  return cleaned.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&apos;";
      default:
        return ch;
    }
  });
}

export function exportLightTablePackJson(data: LightTableProjectData): string {
  return JSON.stringify(
    {
      schema: CEL_LIGHTTABLE_PACK_SCHEMA,
      version: CEL_LIGHTTABLE_PACK_VERSION,
      settings: data.settings,
      pins: data.pins,
      selectedPinId: data.selectedPinId,
    },
    null,
    2,
  );
}

export function exportLightTableCsv(
  data: LightTableProjectData,
  layers: readonly CelSheetLayerItem[],
  totalFrames: number,
): string {
  const headers = [
    "pin_id",
    "frame_1based",
    "label",
    "status",
    "offset_x",
    "offset_y",
    "rotation_deg",
    "scale_pct",
    "opacity_pct",
    "tint_role",
    "visible",
    "locked",
    "cells_summary",
  ];
  const rows: string[] = [headers.join(",")];
  for (const pin of data.pins) {
    const inRange =
      Number.isInteger(pin.sourceFrame) && pin.sourceFrame >= 0 && pin.sourceFrame < totalFrames;
    const summary = inRange ? summarizeLayerCells(layers, pin.sourceFrame).cellsSummary : "範囲外";
    rows.push(
      [
        escapeCsvTextCell(pin.pinId),
        formatCsvNumberCell(pin.sourceFrame + 1),
        escapeCsvTextCell(pin.label),
        escapeCsvTextCell(inRange ? "有効" : "範囲外"),
        formatCsvNumberCell(pin.offsetX),
        formatCsvNumberCell(pin.offsetY),
        formatCsvNumberCell(pin.rotationDeg),
        formatCsvNumberCell(pin.scalePct),
        formatCsvNumberCell(pin.opacityPct),
        escapeCsvTextCell(pin.tintRole),
        escapeCsvTextCell(pin.visible ? "表示" : "非表示"),
        escapeCsvTextCell(pin.locked ? "ロック" : "編集可"),
        escapeCsvTextCell(summary),
      ].join(","),
    );
  }
  return `${CSV_UTF8_BOM}${rows.join("\r\n")}`;
}

export function exportLightTableMarkdown(
  data: LightTableProjectData,
  layers: readonly CelSheetLayerItem[],
  totalFrames: number,
  centerSourceFrame: number,
): string {
  const s = data.settings;
  const lines: string[] = [
    "# ライトテーブル検品シート",
    "",
    `- 現在作業コマ: ${Number.isFinite(centerSourceFrame) ? Math.floor(centerSourceFrame) + 1 : "—"}`,
    `- オニオンスキン: ${s.enabled ? "ON" : "OFF"}（前 ${fmtFinite(s.beforeCount, 0)} / 後 ${fmtFinite(s.afterCount, 0)} コマ・基本透過 ${fmtFinite(s.baseOpacityPct, 1)}%・減衰 ${s.decayCurve === "exponential" ? "指数" : "線形"}・抽出 ${s.filterMode === "keyframes" ? "原画のみ" : "全コマ"}・ループ ${s.loopWrap ? "ON" : "OFF"}・前後色分け ${s.tintEnabled ? "ON" : "OFF"}）`,
    `- パラパラめくり: ${s.flipbookMode === "pingpong" ? "往復" : "巡回"} / ${fmtFinite(s.flipbookFps, 0)} fps`,
    "",
    "| コマ | ラベル | 移動 X | 移動 Y | 回転° | 拡縮% | 透過% | 色役割 | 状態 | セル構成 |",
    "| ---: | :--- | ---: | ---: | ---: | ---: | ---: | :--- | :--- | :--- |",
  ];
  if (data.pins.length === 0) {
    lines.push("| — | ピン留めなし | — | — | — | — | — | — | — | — |");
  } else {
    for (const pin of data.pins) {
      const inRange =
        Number.isInteger(pin.sourceFrame) && pin.sourceFrame >= 0 && pin.sourceFrame < totalFrames;
      const summary = inRange
        ? summarizeLayerCells(layers, pin.sourceFrame).cellsSummary
        : "範囲外";
      const status = `${inRange ? "有効" : "範囲外"} / ${pin.visible ? "表示" : "非表示"} / ${pin.locked ? "ロック" : "可"}`;
      lines.push(
        `| ${fmtFinite(pin.sourceFrame + 1, 0)} | ${escapeMarkdownSinglePass(pin.label)} | ${fmtFinite(pin.offsetX, 1)} | ${fmtFinite(pin.offsetY, 1)} | ${fmtFinite(pin.rotationDeg, 1)} | ${fmtFinite(pin.scalePct, 1)} | ${fmtFinite(pin.opacityPct, 1)} | ${escapeMarkdownSinglePass(pin.tintRole)} | ${escapeMarkdownSinglePass(status)} | ${escapeMarkdownSinglePass(summary)} |`,
      );
    }
  }
  return lines.join("\n");
}

function safeCoord(n: number, fallback = 0): number {
  return Number.isFinite(n) ? roundTo(n, 2) : fallback;
}

export function exportLightTableSvg(
  data: LightTableProjectData,
  layers: readonly CelSheetLayerItem[],
  totalFrames: number,
  centerSourceFrame: number,
  arcGuide?: {
    readonly pinA: LightTablePin;
    readonly pinB: LightTablePin;
    readonly snap: ArcSnapResult;
  } | null,
): string {
  const width = 640;
  const height = 360;
  const cx = width / 2;
  const cy = height / 2;
  const onionSamples = computeOnionSkinLayers(
    layers,
    totalFrames,
    centerSourceFrame,
    data.settings,
  );
  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${EXPORT_SVG_PALETTE.background}" />`,
    `<line x1="${cx}" y1="20" x2="${cx}" y2="${height - 20}" stroke="${EXPORT_SVG_PALETTE.grid}" stroke-dasharray="4 4" />`,
    `<line x1="20" y1="${cy}" x2="${width - 20}" y2="${cy}" stroke="${EXPORT_SVG_PALETTE.grid}" stroke-dasharray="4 4" />`,
  ];

  // Onion-skin silhouette frames
  for (const sample of onionSamples) {
    const color =
      sample.tintRole === "prev"
        ? EXPORT_SVG_PALETTE.prev
        : sample.tintRole === "next"
          ? EXPORT_SVG_PALETTE.next
          : EXPORT_SVG_PALETTE.neutral;
    const opacity = safeCoord(Math.max(0, Math.min(1, sample.opacityPct / 100)), 0.3);
    const shiftX = safeCoord(sample.signedDelta * 30, 0);
    const badgeX = safeCoord(Math.max(46, Math.min(594, cx + sample.signedDelta * 70)), cx);
    parts.push(
      `<g>`,
      `<g opacity="${opacity}" transform="translate(${cx + shiftX} ${cy})">`,
      `<rect x="-56" y="-76" width="112" height="152" rx="14" fill="none" stroke="${color}" stroke-width="2" />`,
      `<circle cx="0" cy="-26" r="22" fill="none" stroke="${color}" stroke-width="2" />`,
      `</g>`,
      `<g transform="translate(${badgeX} 330)">`,
      `<rect x="-33" y="-10" width="66" height="18" rx="3" fill="${EXPORT_SVG_PALETTE.background}" stroke="${color}" stroke-width="1" />`,
      `<text x="0" y="3" text-anchor="middle" fill="${color}" font-size="10">${escapeXmlSinglePass(`${sample.sourceFrame + 1} (${fmtFinite(sample.opacityPct, 0)}%)`)}</text>`,
      `</g>`,
      `</g>`,
    );
  }

  // Current frame
  parts.push(
    `<g transform="translate(${cx} ${cy})">`,
    `<rect x="-58" y="-78" width="116" height="156" rx="14" fill="none" stroke="${EXPORT_SVG_PALETTE.current}" stroke-width="2.5" />`,
    `<circle cx="0" cy="-26" r="23" fill="none" stroke="${EXPORT_SVG_PALETTE.current}" stroke-width="2.5" />`,
    `<text x="0" y="-86" text-anchor="middle" fill="${EXPORT_SVG_PALETTE.current}" font-size="12">${escapeXmlSinglePass(`現在: コマ ${safeCoord(centerSourceFrame + 1, 1)}`)}</text>`,
    `</g>`,
  );

  // Pinned Shift-and-Trace plates
  for (const pin of data.pins) {
    if (!pin.visible) continue;
    const color =
      pin.tintRole === "prev"
        ? EXPORT_SVG_PALETTE.prev
        : pin.tintRole === "next"
          ? EXPORT_SVG_PALETTE.next
          : EXPORT_SVG_PALETTE.neutral;
    const opacity = safeCoord(Math.max(0, Math.min(1, pin.opacityPct / 100)), 0.7);
    const tx = safeCoord(cx + pin.offsetX * 0.6, cx);
    const ty = safeCoord(cy + pin.offsetY * 0.6, cy);
    const rot = safeCoord(pin.rotationDeg, 0);
    const sc = safeCoord(pin.scalePct / 100, 1);
    parts.push(
      `<g opacity="${opacity}" transform="translate(${tx} ${ty}) rotate(${rot}) scale(${sc})">`,
      `<rect x="-50" y="-68" width="100" height="136" rx="12" fill="none" stroke="${color}" stroke-width="2" stroke-dasharray="6 3" />`,
      `<circle cx="0" cy="-22" r="19" fill="none" stroke="${color}" stroke-width="2" />`,
      `<line x1="-8" y1="0" x2="8" y2="0" stroke="${color}" stroke-width="1.5" />`,
      `<line x1="0" y1="-8" x2="0" y2="8" stroke="${color}" stroke-width="1.5" />`,
      `<text x="0" y="84" text-anchor="middle" fill="${color}" font-size="11">${escapeXmlSinglePass(pin.label)}</text>`,
      `</g>`,
    );
  }

  // Arc midpoint guide
  if (arcGuide) {
    const ax = safeCoord(cx + arcGuide.pinA.offsetX * 0.6, cx);
    const ay = safeCoord(cy + arcGuide.pinA.offsetY * 0.6, cy);
    const bx = safeCoord(cx + arcGuide.pinB.offsetX * 0.6, cx);
    const by = safeCoord(cy + arcGuide.pinB.offsetY * 0.6, cy);
    const ctrlX = safeCoord(cx + arcGuide.snap.controlX * 0.6, cx);
    const ctrlY = safeCoord(cy + arcGuide.snap.controlY * 0.6, cy);
    const mx = safeCoord(cx + arcGuide.snap.offsetX * 0.6, cx);
    const my = safeCoord(cy + arcGuide.snap.offsetY * 0.6, cy);
    parts.push(
      `<path d="M ${ax} ${ay} Q ${ctrlX} ${ctrlY} ${bx} ${by}" fill="none" stroke="${EXPORT_SVG_PALETTE.arcGuide}" stroke-width="2" stroke-dasharray="5 4" />`,
      `<circle cx="${mx}" cy="${my}" r="6" fill="${EXPORT_SVG_PALETTE.arcGuide}" />`,
      `<text x="${mx + 10}" y="${my - 8}" fill="${EXPORT_SVG_PALETTE.arcGuide}" font-size="11">${escapeXmlSinglePass(`中間 コマ ${safeCoord(arcGuide.snap.sourceFrame + 1, 1)}`)}</text>`,
    );
  }

  parts.push(`</svg>`);
  return parts.join("\n");
}
