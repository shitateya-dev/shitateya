import {
  ArrowLeftRight,
  BookmarkPlus,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Download,
  FileDown,
  Redo2,
  RotateCcw,
  Search,
  Share2,
  Star,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  attachActiveDragAbortListeners,
  isImeComposingKeyEvent,
  matchesActivePointerId,
  normalizeNumericDraftText,
  releasePointerCaptureSafely,
  trySetPointerCapture,
} from "../../app/pointerImeGuards";
import { registerModalEscapeHandler } from "../../app/useStudioShortcuts";
import type { StudioStateController } from "../../app/useStudioState";
import {
  type ColorWheelOffsetDto,
  type ColorWheelsSpecDto,
  commands,
  type ProjectSnapshotDto_Serialize,
  type SetColorWheelsInput,
} from "../../generated/bindings";
import { photoProActions } from "../photo/photoProStore";
import {
  areWheelsParamsEqual,
  countWheelsDiffFields,
  exportPhotoWheelsPackJson,
  filterWheelsLooks,
  getPhotoWheelsPresetStoreState,
  normalizeWheelsLookNameKey,
  PHOTO_WHEELS_PACK_SCHEMA,
  PHOTO_WHEELS_PRESETS_STORAGE_KEY,
  PHOTO_WHEELS_UNDO_LIMIT,
  type PhotoWheelsCustomLook,
  type PhotoWheelsDuplicateMode,
  photoWheelsPresetActions,
  stripWheelsControlChars,
  usePhotoWheelsPresetStore,
  type WheelsLookParams,
} from "./photoColorWheelsPresetStore";

export type PhotoColorWheelId = "lift" | "gamma" | "gain";

export interface PhotoWheelVector {
  /** Horizontal chromatic balance in [-1, 1] (+x = warm red/yellow, -x = cool blue/cyan) */
  x: number;
  /** Vertical chromatic balance in [-1, 1] (+y = magenta, -y = green) */
  y: number;
  /** Master luma offset in [-1, 1] */
  luma: number;
}

export interface PhotoColorWheelsState {
  lift: PhotoWheelVector;
  gamma: PhotoWheelVector;
  gain: PhotoWheelVector;
}

export interface PhotoColorWheelMeta {
  id: PhotoColorWheelId;
  label: string;
  englishLabel: string;
}

export const PHOTO_COLOR_WHEEL_SPECS: readonly PhotoColorWheelMeta[] = [
  { id: "lift", label: "暗部", englishLabel: "Lift" },
  { id: "gamma", label: "中間", englishLabel: "Gamma" },
  { id: "gain", label: "明部", englishLabel: "Gain" },
];

export const ZERO_PHOTO_WHEEL_VECTOR: PhotoWheelVector = { x: 0, y: 0, luma: 0 };

const SQRT3 = Math.sqrt(3);
const SQRT3_HALF = SQRT3 / 2;
const NEUTRAL_EPSILON = 0.004;
const WHEEL_EXACT_EPSILON = 1e-6;

const LOOK_NAME_MAX_LEN = 80;
const LOOK_NOTE_MAX_LEN = 200;
const LOOK_SEARCH_MAX_LEN = 120;
const JSON_MAX_UTF8_BYTES = 1_048_576;
const JSON_MAX_DEPTH = 16;
const JSON_MAX_CONTAINER_NODES = 10_000;
const POLLUTION_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const STRICT_NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

// Calibrated 120-degree optical hue ring aligned with wheelVectorToRgbOffsetDto:
// 0deg (12h, +y) Magenta -> 60deg (2h) Red -> 120deg (4h) Yellow
// -> 180deg (6h, -y) Green -> 240deg (8h) Cyan -> 300deg (10h) Blue
const PHOTO_WHEEL_RING_GRADIENT =
  "conic-gradient(from 0deg, #d958a0 0deg, #e05555 60deg, #d4b448 120deg, #3fb97a 180deg, #38adc4 240deg, #4b8df8 300deg, #d958a0 360deg)";

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(min, Math.min(max, value));
}

function roundTo(value: number, digits = 3): number {
  const safe = Number.isFinite(value) ? value : 0;
  const factor = 10 ** digits;
  const rounded = Math.round(safe * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function containsControlOrInvisibleChar(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x2028 || code === 0x2029 || code === 0xfeff) {
      return true;
    }
  }
  return false;
}

function makeUniqueKeyCounter() {
  const counts = new Map<string, number>();
  return (base: string): string => {
    const next = (counts.get(base) ?? 0) + 1;
    counts.set(base, next);
    return next === 1 ? base : `${base}__dup_${next}`;
  };
}

function hasRawJsonKeyHazard(raw: string): string | null {
  let i = 0;
  const len = raw.length;
  const stack: ("object" | "array")[] = [];
  let expectKey = false;
  let containerCount = 0;

  while (i < len) {
    const ch = raw[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i += 1;
      continue;
    }
    if (ch === "{") {
      containerCount += 1;
      if (containerCount > JSON_MAX_CONTAINER_NODES) {
        return `JSON の構造ノード数が上限（${JSON_MAX_CONTAINER_NODES.toLocaleString()}）を超えています。`;
      }
      stack.push("object");
      if (stack.length > JSON_MAX_DEPTH) {
        return `JSON のネスト深さが上限（${JSON_MAX_DEPTH}）を超えています。`;
      }
      expectKey = true;
      i += 1;
      continue;
    }
    if (ch === "[") {
      containerCount += 1;
      if (containerCount > JSON_MAX_CONTAINER_NODES) {
        return `JSON の構造ノード数が上限（${JSON_MAX_CONTAINER_NODES.toLocaleString()}）を超えています。`;
      }
      stack.push("array");
      if (stack.length > JSON_MAX_DEPTH) {
        return `JSON のネスト深さが上限（${JSON_MAX_DEPTH}）を超えています。`;
      }
      expectKey = false;
      i += 1;
      continue;
    }
    if (ch === "}" || ch === "]") {
      stack.pop();
      expectKey = false;
      i += 1;
      continue;
    }
    if (ch === ":") {
      expectKey = false;
      i += 1;
      continue;
    }
    if (ch === ",") {
      expectKey = stack[stack.length - 1] === "object";
      i += 1;
      continue;
    }
    if (ch === '"') {
      const start = i;
      i += 1;
      let escaped = false;
      while (i < len) {
        const c = raw[i];
        if (escaped) {
          escaped = false;
          i += 1;
          continue;
        }
        if (c === "\\") {
          escaped = true;
          i += 1;
          continue;
        }
        if (c === '"') {
          i += 1;
          break;
        }
        i += 1;
      }
      if (expectKey) {
        let j = i;
        while (
          j < len &&
          (raw[j] === " " || raw[j] === "\t" || raw[j] === "\r" || raw[j] === "\n")
        ) {
          j += 1;
        }
        if (raw[j] === ":") {
          let decoded = "";
          try {
            decoded = JSON.parse(raw.slice(start, i)) as string;
          } catch {
            return "JSON のキー文字列が不正です。";
          }
          if (POLLUTION_KEYS.has(decoded)) {
            return `危険なキー「${decoded}」を含む共有データは取り込めません。`;
          }
          if (containsControlOrInvisibleChar(decoded)) {
            return "JSON のキーに制御文字・不可視文字が含まれているため取り込めません。";
          }
        }
        expectKey = false;
      }
      continue;
    }
    // Raw number literal check (rejects overflow like 1e309 -> Infinity)
    if (ch === "-" || (ch >= "0" && ch <= "9")) {
      const start = i;
      i += 1;
      while (i < len && /[0-9eE+\-.]/.test(raw[i])) {
        i += 1;
      }
      const token = raw.slice(start, i);
      const num = Number(token);
      if (!Number.isFinite(num)) {
        return `有限でない数値（${token}）が含まれているため取り込めません。`;
      }
      expectKey = false;
      continue;
    }
    i += 1;
  }
  return null;
}

function validateParsedJsonStructure(root: unknown): string | null {
  const stack: { value: unknown; depth: number }[] = [{ value: root, depth: 0 }];
  let containerCount = 0;

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    const { value, depth } = current;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        return "非有限の数値（NaN / Infinity）が含まれているため取り込めません。";
      }
      continue;
    }
    if (!value || typeof value !== "object") continue;
    const nextDepth = depth + 1;
    if (nextDepth > JSON_MAX_DEPTH) {
      return `JSON のネスト深さが上限（${JSON_MAX_DEPTH}）を超えています。`;
    }
    containerCount += 1;
    if (containerCount > JSON_MAX_CONTAINER_NODES) {
      return `JSON の構造ノード数が上限（${JSON_MAX_CONTAINER_NODES.toLocaleString()}）を超えています。`;
    }
    if (Array.isArray(value)) {
      for (let i = value.length - 1; i >= 0; i -= 1) {
        stack.push({ value: value[i], depth: nextDepth });
      }
    } else {
      const keys = Object.keys(value);
      for (let i = keys.length - 1; i >= 0; i -= 1) {
        const key = keys[i];
        if (POLLUTION_KEYS.has(key)) {
          return `危険なキー「${key}」を含む共有データは取り込めません。`;
        }
        if (containsControlOrInvisibleChar(key)) {
          return "JSON のキーに制御文字・不可視文字が含まれているため取り込めません。";
        }
        stack.push({
          value: (value as Record<string, unknown>)[key],
          depth: nextDepth,
        });
      }
    }
  }
  return null;
}

interface WheelsJsonGateResult {
  readonly ok: boolean;
  readonly error?: string;
}

function validateWheelsPackJsonStrict(rawText: string): WheelsJsonGateResult {
  if (!rawText.trim()) {
    return { ok: false, error: "取り込む共有データを貼り付けてください。" };
  }
  const bytes = utf8ByteLength(rawText);
  if (bytes > JSON_MAX_UTF8_BYTES) {
    return {
      ok: false,
      error: `共有データのサイズ（${bytes.toLocaleString()} バイト）が上限（1 MiB / ${JSON_MAX_UTF8_BYTES.toLocaleString()} バイト）を超えています。`,
    };
  }
  const rawHazard = hasRawJsonKeyHazard(rawText);
  if (rawHazard) {
    return { ok: false, error: rawHazard };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "共有データの形式が正しくないため取り込めません（破損JSON）。" };
  }
  const structError = validateParsedJsonStructure(parsed);
  if (structError) {
    return { ok: false, error: structError };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "共有データの形式が正しくありません。" };
  }
  const obj = parsed as { schema?: unknown; looks?: unknown };
  if (obj.schema !== PHOTO_WHEELS_PACK_SCHEMA) {
    return { ok: false, error: "カラーホイールルック共有パックの形式ではありません。" };
  }
  if (!Array.isArray(obj.looks) || obj.looks.length === 0) {
    return { ok: false, error: "取り込むルック項目が空です（0件）。" };
  }
  const seenNames = new Set<string>();
  let validCount = 0;
  for (let i = 0; i < obj.looks.length; i += 1) {
    const item = obj.looks[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as { name?: unknown };
    const cleanedName = stripWheelsControlChars(rec.name).slice(0, LOOK_NAME_MAX_LEN);
    if (!cleanedName) continue;
    const nameKey = normalizeWheelsLookNameKey(cleanedName);
    if (seenNames.has(nameKey)) {
      return {
        ok: false,
        error: `パック内に重複するルック名「${cleanedName}」が含まれています。`,
      };
    }
    seenNames.add(nameKey);
    validCount += 1;
  }
  if (validCount === 0) {
    return {
      ok: false,
      error: "検証の結果、取り込める有効なルックが 0 件でした（全件除外）。",
    };
  }
  return { ok: true };
}

function resolveWheelsStorageLikeStore(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof globalThis.sessionStorage !== "undefined" && globalThis.sessionStorage) {
      return globalThis.sessionStorage;
    }
  } catch {
    // Ignore restricted environments
  }
  return null;
}

function verifyWheelsPersistedState(
  expectedLooks: readonly PhotoWheelsCustomLook[],
): string | null {
  const storage = resolveWheelsStorageLikeStore();
  if (!storage) {
    // 記憶域が解決できない環境はメモリのみ運用（既存契約）のため失敗扱いにしない
    return null;
  }
  let raw: string | null = null;
  try {
    raw = storage.getItem(PHOTO_WHEELS_PRESETS_STORAGE_KEY);
  } catch {
    return "メモリ上は反映済みですが、保存先の読み戻しに失敗しました。再読み込みすると失われる可能性があります。";
  }
  if (!raw) {
    return "メモリ上は反映済みですが、保存先へ書き込みを確認できませんでした。再読み込みすると失われる可能性があります。";
  }
  try {
    const expectedFavoriteIds = expectedLooks.filter((l) => l.favorite).map((l) => l.id);
    const expectedPayload = JSON.stringify({
      schema: PHOTO_WHEELS_PACK_SCHEMA,
      looks: expectedLooks,
      favoriteIds: expectedFavoriteIds,
    });
    const parsed = JSON.parse(raw);
    const normalizedExpected = JSON.parse(expectedPayload);
    if (JSON.stringify(parsed) !== JSON.stringify(normalizedExpected)) {
      return "メモリ上は反映済みですが、保存先の内容が最新状態と一致しませんでした。再読み込みすると失われる可能性があります。";
    }
  } catch {
    return "メモリ上は反映済みですが、保存先のデータが破損している可能性があります。再読み込みすると失われる可能性があります。";
  }
  return null;
}

function validateLookFieldText(
  raw: string,
  label: string,
  maxLen: number,
  required = false,
): string | null {
  if (containsControlOrInvisibleChar(raw)) {
    return `${label}に制御文字・不可視文字は使用できません。`;
  }
  if (raw.length > maxLen) {
    return `${label}は ${maxLen} 文字以内で入力してください（現在 ${raw.length} 文字）。`;
  }
  if (required && raw.trim().length === 0) {
    return `${label}を入力してください。`;
  }
  return null;
}

export function createDefaultPhotoColorWheels(): PhotoColorWheelsState {
  return {
    lift: { ...ZERO_PHOTO_WHEEL_VECTOR },
    gamma: { ...ZERO_PHOTO_WHEEL_VECTOR },
    gain: { ...ZERO_PHOTO_WHEEL_VECTOR },
  };
}

export function clampPhotoWheelPoint(x: number, y: number): { x: number; y: number } {
  const safeX = Number.isFinite(x) ? x : 0;
  const safeY = Number.isFinite(y) ? y : 0;
  const radius = Math.hypot(safeX, safeY);
  if (radius <= 1) {
    return { x: roundTo(safeX, 3), y: roundTo(safeY, 3) };
  }
  return {
    x: roundTo(safeX / radius, 3),
    y: roundTo(safeY / radius, 3),
  };
}

export function clampPhotoWheelLuma(luma: number): number {
  return roundTo(clamp(luma, -1, 1), 3);
}

export function areWheelVectorsEqual(a: PhotoWheelVector, b: PhotoWheelVector): boolean {
  return (
    Math.abs(a.x - b.x) < WHEEL_EXACT_EPSILON &&
    Math.abs(a.y - b.y) < WHEEL_EXACT_EPSILON &&
    Math.abs(a.luma - b.luma) < WHEEL_EXACT_EPSILON
  );
}

export function areColorWheelsEqual(a: PhotoColorWheelsState, b: PhotoColorWheelsState): boolean {
  return (
    areWheelVectorsEqual(a.lift, b.lift) &&
    areWheelVectorsEqual(a.gamma, b.gamma) &&
    areWheelVectorsEqual(a.gain, b.gain)
  );
}

export interface WheelDragControllerOptions {
  onDraft: (vector: PhotoWheelVector | null) => void;
  onCommit: (vector: PhotoWheelVector) => void;
  onRelease?: (kind: "puck" | "luma", pointerId: number, captured: boolean) => void;
}

interface WheelDragSession {
  kind: "puck" | "luma";
  pointerId: number;
  startVector: PhotoWheelVector;
  currentVector: PhotoWheelVector;
  captured: boolean;
  cancelled: boolean;
  cleanupAbort: () => void;
}

export function createWheelDragController(options: WheelDragControllerOptions) {
  let session: WheelDragSession | null = null;
  let keyboardPendingLuma: PhotoWheelVector | null = null;

  const isDragging = () => session !== null && !session.cancelled;
  const isLumaDragging = () => session !== null && session.kind === "luma" && !session.cancelled;

  const cancel = (pointerId?: number, terminal = true): boolean => {
    const active = session;
    if (!active) return false;
    if (pointerId !== undefined && !matchesActivePointerId(active.pointerId, pointerId)) {
      return false;
    }
    if (active.kind === "luma") {
      if (active.cancelled) {
        if (terminal) {
          session = null;
          active.cleanupAbort();
          options.onRelease?.("luma", active.pointerId, active.captured);
          return true;
        }
        return false;
      }
      if (terminal) {
        session = null;
        active.cleanupAbort();
        options.onRelease?.("luma", active.pointerId, active.captured);
      } else {
        active.cancelled = true;
        active.cleanupAbort();
      }
      options.onDraft(null);
      return true;
    }
    session = null;
    active.cleanupAbort();
    options.onRelease?.("puck", active.pointerId, active.captured);
    options.onDraft(null);
    return true;
  };

  const clearCancelledLuma = (): boolean => {
    if (session?.kind !== "luma" || !session.cancelled) return false;
    const active = session;
    session = null;
    active.cleanupAbort();
    options.onRelease?.("luma", active.pointerId, active.captured);
    return true;
  };

  const startPuck = (
    pointerId: number,
    startVector: PhotoWheelVector,
    button: number,
    captured = false,
  ): boolean => {
    if (button !== 0) return false;
    if (session) {
      session.cleanupAbort();
      options.onRelease?.(session.kind, session.pointerId, session.captured);
      session = null;
      options.onDraft(null);
    }
    const frozen: PhotoWheelVector = { ...startVector };
    const cleanupAbort = attachActiveDragAbortListeners({
      onCancel: (reason) => {
        cancel(pointerId, reason === "blur");
      },
    });
    session = {
      kind: "puck",
      pointerId,
      startVector: frozen,
      currentVector: { ...frozen },
      captured,
      cancelled: false,
      cleanupAbort,
    };
    return true;
  };

  const setPuckCaptured = (pointerId: number, captured: boolean): void => {
    if (
      session &&
      session.kind === "puck" &&
      matchesActivePointerId(session.pointerId, pointerId)
    ) {
      session.captured = captured;
    }
  };

  const updatePuck = (pointerId: number, point: { x: number; y: number }): boolean => {
    const active = session;
    if (
      !active ||
      active.cancelled ||
      active.kind !== "puck" ||
      !matchesActivePointerId(active.pointerId, pointerId)
    ) {
      return false;
    }
    const clamped = clampPhotoWheelPoint(point.x, point.y);
    const next: PhotoWheelVector = {
      x: clamped.x,
      y: clamped.y,
      luma: active.startVector.luma,
    };
    if (areWheelVectorsEqual(next, active.currentVector)) return false;
    active.currentVector = next;
    options.onDraft(next);
    return true;
  };

  const startLuma = (pointerId: number, startVector: PhotoWheelVector): boolean => {
    if (session) {
      session.cleanupAbort();
      options.onRelease?.(session.kind, session.pointerId, session.captured);
      session = null;
      options.onDraft(null);
    }
    keyboardPendingLuma = null;
    const frozen: PhotoWheelVector = { ...startVector };
    const cleanupAbort = attachActiveDragAbortListeners({
      onCancel: (reason) => {
        cancel(pointerId, reason === "blur");
      },
    });
    session = {
      kind: "luma",
      pointerId,
      startVector: frozen,
      currentVector: { ...frozen },
      captured: false,
      cancelled: false,
      cleanupAbort,
    };
    return true;
  };

  const updateLuma = (rawLuma: number, fallbackVector?: PhotoWheelVector): boolean => {
    const nextLuma = clampPhotoWheelLuma(rawLuma);
    const active = session;
    if (active && active.kind === "luma") {
      if (active.cancelled) return false;
      const next: PhotoWheelVector = {
        x: active.startVector.x,
        y: active.startVector.y,
        luma: nextLuma,
      };
      if (areWheelVectorsEqual(next, active.currentVector)) return false;
      active.currentVector = next;
      options.onDraft(next);
      return true;
    }
    if (!fallbackVector) return false;
    const next: PhotoWheelVector = { ...fallbackVector, luma: nextLuma };
    if (areWheelVectorsEqual(next, fallbackVector)) {
      if (keyboardPendingLuma !== null) {
        keyboardPendingLuma = null;
        options.onDraft(null);
      }
      return false;
    }
    keyboardPendingLuma = next;
    options.onDraft(next);
    return true;
  };

  const end = (pointerId: number): boolean => {
    const active = session;
    if (!active || !matchesActivePointerId(active.pointerId, pointerId)) return false;
    session = null;
    active.cleanupAbort();
    options.onRelease?.(active.kind, active.pointerId, active.captured);
    options.onDraft(null);
    if (!active.cancelled && !areWheelVectorsEqual(active.currentVector, active.startVector)) {
      options.onCommit(active.currentVector);
      return true;
    }
    return false;
  };

  const flushKeyboardLuma = (): boolean => {
    if (!keyboardPendingLuma) return false;
    const pending = keyboardPendingLuma;
    keyboardPendingLuma = null;
    options.onDraft(null);
    options.onCommit(pending);
    return true;
  };

  const dispose = (): void => {
    if (session) {
      const active = session;
      session = null;
      active.cleanupAbort();
      options.onRelease?.(active.kind, active.pointerId, active.captured);
      options.onDraft(null);
    }
    keyboardPendingLuma = null;
  };

  return {
    isDragging,
    isLumaDragging,
    startPuck,
    setPuckCaptured,
    updatePuck,
    startLuma,
    updateLuma,
    end,
    cancel,
    clearCancelledLuma,
    flushKeyboardLuma,
    dispose,
  };
}

export function computePhotoWheelPointFromDrag(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  paddingPx = 6,
): { x: number; y: number } {
  if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
    return { x: 0, y: 0 };
  }
  const safeW = Number.isFinite(rect.width) && rect.width > 0 ? rect.width : 1;
  const safeH = Number.isFinite(rect.height) && rect.height > 0 ? rect.height : 1;
  const safePad = Number.isFinite(paddingPx) ? Math.max(0, paddingPx) : 0;
  const centerX = (Number.isFinite(rect.left) ? rect.left : 0) + safeW / 2;
  const centerY = (Number.isFinite(rect.top) ? rect.top : 0) + safeH / 2;
  const maxRadius = Math.max(1, Math.min(safeW, safeH) / 2 - safePad);
  const dx = (clientX - centerX) / maxRadius;
  const dy = (centerY - clientY) / maxRadius;
  return clampPhotoWheelPoint(dx, dy);
}

export function wheelVectorToRgbOffsetDto(vector: PhotoWheelVector): ColorWheelOffsetDto {
  const pt = clampPhotoWheelPoint(vector.x, vector.y);
  const r = roundTo(clamp(pt.x * SQRT3_HALF + pt.y * 0.5, -1, 1), 3);
  const g = roundTo(clamp(-pt.y, -1, 1), 3);
  const b = roundTo(clamp(-pt.x * SQRT3_HALF + pt.y * 0.5, -1, 1), 3);
  return {
    r,
    g,
    b,
    luma: clampPhotoWheelLuma(vector.luma),
  };
}

export function rgbOffsetDtoToWheelVector(
  offset: ColorWheelOffsetDto | null | undefined,
): PhotoWheelVector {
  if (!offset) return { ...ZERO_PHOTO_WHEEL_VECTOR };
  const r = clamp(offset.r ?? 0, -1, 1);
  const g = clamp(offset.g ?? 0, -1, 1);
  const b = clamp(offset.b ?? 0, -1, 1);
  const rawX = (r - b) / SQRT3;
  const rawY = (r + b - 2 * g) / 3;
  const pt = clampPhotoWheelPoint(rawX, rawY);
  return {
    x: pt.x,
    y: pt.y,
    luma: clampPhotoWheelLuma(offset.luma ?? 0),
  };
}

export function toColorWheelsSpecDto(wheels: PhotoColorWheelsState): ColorWheelsSpecDto {
  return {
    lift: wheelVectorToRgbOffsetDto(wheels.lift),
    gamma: wheelVectorToRgbOffsetDto(wheels.gamma),
    gain: wheelVectorToRgbOffsetDto(wheels.gain),
  };
}

export function fromColorWheelsSpecDto(
  dto: ColorWheelsSpecDto | null | undefined,
): PhotoColorWheelsState {
  if (!dto) return createDefaultPhotoColorWheels();
  return {
    lift: rgbOffsetDtoToWheelVector(dto.lift),
    gamma: rgbOffsetDtoToWheelVector(dto.gamma),
    gain: rgbOffsetDtoToWheelVector(dto.gain),
  };
}

export function toSetColorWheelsInput(
  projectId: string,
  wheels: PhotoColorWheelsState,
): SetColorWheelsInput {
  return {
    projectId,
    colorWheels: toColorWheelsSpecDto(wheels),
  };
}

export function updatePhotoColorWheel(
  wheels: PhotoColorWheelsState,
  wheelId: PhotoColorWheelId,
  patch: Partial<PhotoWheelVector>,
): PhotoColorWheelsState {
  const current = wheels[wheelId];
  const nextPoint = clampPhotoWheelPoint(patch.x ?? current.x, patch.y ?? current.y);
  const nextLuma = clampPhotoWheelLuma(patch.luma ?? current.luma);
  return {
    ...wheels,
    [wheelId]: {
      x: nextPoint.x,
      y: nextPoint.y,
      luma: nextLuma,
    },
  };
}

export function resetSinglePhotoColorWheel(
  wheels: PhotoColorWheelsState,
  wheelId: PhotoColorWheelId,
): PhotoColorWheelsState {
  return {
    ...wheels,
    [wheelId]: { ...ZERO_PHOTO_WHEEL_VECTOR },
  };
}

export function isPhotoWheelNeutral(vector: PhotoWheelVector): boolean {
  return (
    Math.abs(vector.x) <= NEUTRAL_EPSILON &&
    Math.abs(vector.y) <= NEUTRAL_EPSILON &&
    Math.abs(vector.luma) <= NEUTRAL_EPSILON
  );
}

export function isPhotoColorWheelsNeutral(wheels: PhotoColorWheelsState): boolean {
  return (
    isPhotoWheelNeutral(wheels.lift) &&
    isPhotoWheelNeutral(wheels.gamma) &&
    isPhotoWheelNeutral(wheels.gain)
  );
}

export interface PhotoColorWheelsIpcBackend {
  setColorWheels(input: SetColorWheelsInput): Promise<ProjectSnapshotDto_Serialize>;
}

export async function executeSetPhotoColorWheels(
  projectId: string,
  wheels: PhotoColorWheelsState,
  backend: PhotoColorWheelsIpcBackend = commands,
): Promise<ProjectSnapshotDto_Serialize | null> {
  if (!projectId) return null;
  try {
    const updated = await backend.setColorWheels(toSetColorWheelsInput(projectId, wheels));
    photoProActions.applyTauriSnapshot(updated);
    return updated;
  } catch {
    return null;
  }
}

function formatSigned(val: number, digits = 2): string {
  const safe = Number.isFinite(val) ? val : 0;
  const fixed = Math.abs(safe) < 10 ** -digits / 2 ? (0).toFixed(digits) : safe.toFixed(digits);
  return safe > 10 ** -digits / 2 ? `+${fixed}` : fixed;
}

function formatPrecisionNumber(val: number): string {
  const rounded = roundTo(val, 3);
  return String(rounded);
}

function computeTintGlowRgba(offset: ColorWheelOffsetDto): string {
  const r = Math.round(clamp(128 + (offset.r ?? 0) * 127, 0, 255));
  const g = Math.round(clamp(128 + (offset.g ?? 0) * 127, 0, 255));
  const b = Math.round(clamp(128 + (offset.b ?? 0) * 127, 0, 255));
  const intensity = Math.min(
    0.34,
    Math.max(Math.abs(offset.r ?? 0), Math.abs(offset.g ?? 0), Math.abs(offset.b ?? 0)) * 0.36,
  );
  return `rgba(${r}, ${g}, ${b}, ${intensity.toFixed(2)})`;
}

interface SinglePhotoColorWheelProps {
  meta: PhotoColorWheelMeta;
  vector: PhotoWheelVector;
  projectKey: string;
  disabled: boolean;
  onChange: (next: PhotoWheelVector) => void;
  onReset: () => void;
}

const DISABLED_BTN_CLASS_LOCAL =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

function SinglePhotoColorWheel({
  meta,
  vector,
  projectKey,
  disabled,
  onChange,
  onReset,
}: SinglePhotoColorWheelProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [draftVector, setDraftVector] = useState<PhotoWheelVector | null>(null);
  const windowFallbackCleanupRef = useRef<(() => void) | null>(null);
  const lumaFallbackCleanupRef = useRef<(() => void) | null>(null);
  const latestOnChangeRef = useRef(onChange);
  latestOnChangeRef.current = onChange;

  const cleanupWindowFallback = useCallback(() => {
    if (windowFallbackCleanupRef.current) {
      const fn = windowFallbackCleanupRef.current;
      windowFallbackCleanupRef.current = null;
      fn();
    }
  }, []);

  const cleanupLumaFallback = useCallback(() => {
    if (lumaFallbackCleanupRef.current) {
      const fn = lumaFallbackCleanupRef.current;
      lumaFallbackCleanupRef.current = null;
      fn();
    }
  }, []);

  const dragControllerRef = useRef<ReturnType<typeof createWheelDragController> | null>(null);
  if (!dragControllerRef.current) {
    dragControllerRef.current = createWheelDragController({
      onDraft: (nextDraft) => {
        setDraftVector(nextDraft);
      },
      onCommit: (nextVec) => {
        latestOnChangeRef.current(nextVec);
      },
      onRelease: (kind, pointerId, captured) => {
        if (kind === "luma") {
          cleanupLumaFallback();
          return;
        }
        cleanupWindowFallback();
        if (captured) {
          releasePointerCaptureSafely(svgRef.current, pointerId);
        }
      },
    });
  }

  useEffect(() => {
    return () => {
      cleanupWindowFallback();
      cleanupLumaFallback();
      dragControllerRef.current?.dispose();
    };
  }, [cleanupWindowFallback, cleanupLumaFallback]);

  useEffect(() => {
    if (!disabled) return;
    cleanupWindowFallback();
    cleanupLumaFallback();
    dragControllerRef.current?.dispose();
  }, [disabled, cleanupWindowFallback, cleanupLumaFallback]);

  const prevProjectKeyRef = useRef(projectKey);
  useEffect(() => {
    if (prevProjectKeyRef.current !== projectKey) {
      prevProjectKeyRef.current = projectKey;
      cleanupWindowFallback();
      cleanupLumaFallback();
      dragControllerRef.current?.dispose();
    }
  }, [projectKey, cleanupWindowFallback, cleanupLumaFallback]);

  const displayedVector = draftVector ?? vector;
  const isModified = !areWheelVectorsEqual(displayedVector, ZERO_PHOTO_WHEEL_VECTOR);
  const rgbOffset = useMemo(() => wheelVectorToRgbOffsetDto(displayedVector), [displayedVector]);
  const tintGlow = useMemo(() => computeTintGlowRgba(rgbOffset), [rgbOffset]);

  const pointFromClientPos = (
    clientX: number,
    clientY: number,
  ): { x: number; y: number } | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    return computePhotoWheelPointFromDrag(clientX, clientY, svg.getBoundingClientRect(), 5);
  };

  const handlePointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (disabled || e.button !== 0) return;
    const ctrl = dragControllerRef.current;
    if (!ctrl) return;
    if (!ctrl.startPuck(e.pointerId, vector, e.button, false)) return;
    const captured = trySetPointerCapture(e.currentTarget, e.pointerId);
    ctrl.setPuckCaptured(e.pointerId, captured);
    const pt = pointFromClientPos(e.clientX, e.clientY);
    if (pt) ctrl.updatePuck(e.pointerId, pt);

    cleanupWindowFallback();
    if (typeof window !== "undefined") {
      const onWinMove = (ev: PointerEvent) => {
        if (!matchesActivePointerId(e.pointerId, ev.pointerId)) return;
        const p = pointFromClientPos(ev.clientX, ev.clientY);
        if (p) ctrl.updatePuck(ev.pointerId, p);
      };
      const onWinUp = (ev: PointerEvent) => {
        if (!matchesActivePointerId(e.pointerId, ev.pointerId)) return;
        ctrl.end(ev.pointerId);
      };
      const onWinCancel = (ev: PointerEvent) => {
        if (!matchesActivePointerId(e.pointerId, ev.pointerId)) return;
        ctrl.cancel(ev.pointerId);
      };
      if (!captured) {
        window.addEventListener("pointermove", onWinMove);
      }
      window.addEventListener("pointerup", onWinUp);
      window.addEventListener("pointercancel", onWinCancel);
      windowFallbackCleanupRef.current = () => {
        if (!captured) {
          window.removeEventListener("pointermove", onWinMove);
        }
        window.removeEventListener("pointerup", onWinUp);
        window.removeEventListener("pointercancel", onWinCancel);
      };
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (disabled || !dragControllerRef.current?.isDragging()) return;
    const pt = pointFromClientPos(e.clientX, e.clientY);
    if (pt) dragControllerRef.current.updatePuck(e.pointerId, pt);
  };

  const handlePointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    dragControllerRef.current?.end(e.pointerId);
  };

  const handlePointerCancel = (e: ReactPointerEvent<SVGSVGElement>) => {
    dragControllerRef.current?.cancel(e.pointerId);
  };

  const handleLumaPointerDown = (e: ReactPointerEvent<HTMLInputElement>) => {
    if (disabled || e.button !== 0) return;
    const ctrl = dragControllerRef.current;
    if (!ctrl) return;
    ctrl.startLuma(e.pointerId, vector);
    cleanupLumaFallback();
    if (typeof window !== "undefined") {
      const onWinUp = (ev: PointerEvent) => {
        if (!matchesActivePointerId(e.pointerId, ev.pointerId)) return;
        ctrl.end(e.pointerId);
      };
      const onWinCancel = (ev: PointerEvent) => {
        if (!matchesActivePointerId(e.pointerId, ev.pointerId)) return;
        ctrl.cancel(ev.pointerId, true);
      };
      window.addEventListener("pointerup", onWinUp);
      window.addEventListener("pointercancel", onWinCancel);
      lumaFallbackCleanupRef.current = () => {
        window.removeEventListener("pointerup", onWinUp);
        window.removeEventListener("pointercancel", onWinCancel);
      };
    }
  };

  const handleSafeReset = () => {
    if (disabled) return;
    dragControllerRef.current?.dispose();
    if (!areWheelVectorsEqual(vector, ZERO_PHOTO_WHEEL_VECTOR)) {
      onReset();
    }
  };

  const handleKeyDown = (e: ReactKeyboardEvent<SVGSVGElement>) => {
    if (disabled || isImeComposingKeyEvent(e)) return;
    const step = e.shiftKey ? 0.15 : 0.05;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      e.stopPropagation();
      const pt = clampPhotoWheelPoint(vector.x - step, vector.y);
      const next = { ...vector, x: pt.x, y: pt.y };
      if (!areWheelVectorsEqual(next, vector)) onChange(next);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      e.stopPropagation();
      const pt = clampPhotoWheelPoint(vector.x + step, vector.y);
      const next = { ...vector, x: pt.x, y: pt.y };
      if (!areWheelVectorsEqual(next, vector)) onChange(next);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      const pt = clampPhotoWheelPoint(vector.x, vector.y + step);
      const next = { ...vector, x: pt.x, y: pt.y };
      if (!areWheelVectorsEqual(next, vector)) onChange(next);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      const pt = clampPhotoWheelPoint(vector.x, vector.y - step);
      const next = { ...vector, x: pt.x, y: pt.y };
      if (!areWheelVectorsEqual(next, vector)) onChange(next);
    } else if (e.key === "0" || e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      handleSafeReset();
    }
  };

  // Map normalized [-1, 1] vector onto 84x84 SVG coordinates (center 42, usable radius 32)
  const center = 42;
  const maxR = 32;
  const puckX = Number((center + displayedVector.x * maxR).toFixed(2));
  const puckY = Number((center - displayedVector.y * maxR).toFixed(2));
  const lumaRatio = (displayedVector.luma + 1) / 2;

  return (
    <div
      data-photo-color-wheel={meta.id}
      className={`flex min-w-0 flex-col items-center rounded-[3px] border px-1 py-1.5 ${
        disabled
          ? "border-[var(--select-border-disabled)] bg-[var(--select-bg-disabled)]"
          : "border-[var(--border-subtle)] bg-[var(--bg-surface)]/75"
      }`}
    >
      {/* Wheel Header + Individual Reset */}
      <div className="mb-1 flex w-full flex-wrap items-center justify-between gap-0.5 px-0.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-0.5">
          <span className="min-w-0 break-words text-[10px] font-semibold text-[var(--text-primary)]">
            {meta.label}
          </span>
          <span className="hidden text-[10px] tracking-[0.03em] text-[var(--text-muted)] sm:inline">
            {meta.englishLabel}
          </span>
        </div>
        <button
          type="button"
          disabled={disabled || !isModified}
          onClick={handleSafeReset}
          onKeyDown={(e) => {
            if (isImeComposingKeyEvent(e)) return;
            if (e.repeat && (e.key === "Enter" || e.key === " ")) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          aria-label={`${meta.label} (${meta.englishLabel}) ホイールをリセット`}
          title={`${meta.label} (${meta.englishLabel}) をリセット`}
          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-[2px] ${DISABLED_BTN_CLASS_LOCAL} ${
            isModified
              ? "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              : "pointer-events-none text-[var(--select-fg-disabled)]"
          }`}
        >
          <RotateCcw className="h-2.5 w-2.5" strokeWidth={1.75} />
        </button>
      </div>

      {/* Circular Hue Ring + Interactive SVG Wheel */}
      <div
        className="relative aspect-square w-full max-w-[76px] rounded-full p-[3.5px]"
        style={{ background: PHOTO_WHEEL_RING_GRADIENT }}
      >
        <div className="relative h-full w-full overflow-hidden rounded-full border border-[var(--border-default)] bg-[var(--bg-canvas)]">
          <svg
            ref={svgRef}
            viewBox="0 0 84 84"
            role="application"
            tabIndex={disabled ? -1 : 0}
            data-photo-wheel-svg={meta.id}
            aria-label={`${meta.label} (${meta.englishLabel}) カラーホイール`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onLostPointerCapture={handlePointerCancel}
            onDoubleClick={handleSafeReset}
            onKeyDown={handleKeyDown}
            className={`block h-full w-full touch-none select-none outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent-focus)] ${
              disabled ? "cursor-not-allowed" : "cursor-crosshair"
            }`}
          >
            <title>{`${meta.label} (${meta.englishLabel}) ドラッグで色調調整 / ダブルクリックでリセット`}</title>
            {/* Dynamic chromatic tint backdrop */}
            <circle cx="42" cy="42" r="39" fill={tintGlow} />
            {/* Precision concentric guide rings */}
            <circle
              cx="42"
              cy="42"
              r="33"
              fill="none"
              stroke="var(--border-default)"
              strokeWidth="1"
            />
            <circle
              cx="42"
              cy="42"
              r="16.5"
              fill="none"
              stroke="var(--border-subtle)"
              strokeWidth="0.75"
              strokeDasharray="2 2"
            />
            {/* Neutral center crosshairs */}
            <line x1="6" y1="42" x2="78" y2="42" stroke="var(--border-default)" strokeWidth="0.8" />
            <line x1="42" y1="6" x2="42" y2="78" stroke="var(--border-default)" strokeWidth="0.8" />
            <circle cx="42" cy="42" r="1.5" fill="var(--text-muted)" />
            {/* Chroma displacement vector */}
            {(Math.abs(displayedVector.x) > 0.01 || Math.abs(displayedVector.y) > 0.01) && (
              <line
                x1="42"
                y1="42"
                x2={puckX}
                y2={puckY}
                stroke="var(--accent-focus)"
                strokeWidth="1.2"
                strokeOpacity="0.85"
              />
            )}
            {/* Draggable crosshair puck */}
            <g data-wheel-puck={meta.id} transform={`translate(${puckX}, ${puckY})`}>
              <circle
                cx="0"
                cy="0"
                r="5.2"
                fill="var(--bg-panel)"
                fillOpacity="0.9"
                stroke={isModified ? "var(--accent-focus)" : "var(--text-secondary)"}
                strokeWidth="1.4"
              />
              <line
                x1="-2.8"
                y1="0"
                x2="2.8"
                y2="0"
                stroke="var(--text-primary)"
                strokeWidth="0.9"
              />
              <line
                x1="0"
                y1="-2.8"
                x2="0"
                y2="2.8"
                stroke="var(--text-primary)"
                strokeWidth="0.9"
              />
            </g>
          </svg>
        </div>
      </div>

      {/* Master Luma Jog Slider */}
      <div className="mt-1.5 w-full space-y-0.5 px-0.5">
        <div className="relative flex h-3.5 items-center">
          <div className="pointer-events-none relative h-[4px] w-full overflow-hidden rounded-[1px] border border-[var(--border-default)] bg-[var(--bg-canvas)]">
            <span className="absolute bottom-0 left-1/2 top-0 w-[1px] bg-[var(--text-muted)]" />
            <span
              className="absolute bottom-0 top-0 bg-[var(--accent-focus)]"
              style={{
                left: `${Math.min(0.5, lumaRatio) * 100}%`,
                width: `${Math.abs(lumaRatio - 0.5) * 100}%`,
              }}
            />
          </div>
          <input
            type="range"
            min={-1}
            max={1}
            step={0.02}
            value={displayedVector.luma}
            disabled={disabled}
            aria-label={`${meta.label} (${meta.englishLabel}) 輝度`}
            title="輝度オフセット（ダブルクリックで 0 に戻す）"
            onPointerDown={handleLumaPointerDown}
            onChange={(e) => {
              const parsed = Number.parseFloat(e.target.value);
              if (!Number.isFinite(parsed)) return;
              dragControllerRef.current?.updateLuma(parsed, vector);
            }}
            onPointerUp={(e) => {
              dragControllerRef.current?.end(e.pointerId);
            }}
            onPointerCancel={(e) => {
              dragControllerRef.current?.cancel(e.pointerId, true);
            }}
            onKeyDown={(e) => {
              if (isImeComposingKeyEvent(e)) return;
              if (
                e.key === "ArrowLeft" ||
                e.key === "ArrowRight" ||
                e.key === "ArrowUp" ||
                e.key === "ArrowDown" ||
                e.key === "Home" ||
                e.key === "End" ||
                e.key === "PageUp" ||
                e.key === "PageDown"
              ) {
                dragControllerRef.current?.clearCancelledLuma();
              }
            }}
            onKeyUp={(e) => {
              if (isImeComposingKeyEvent(e)) return;
              dragControllerRef.current?.flushKeyboardLuma();
            }}
            onBlur={() => {
              dragControllerRef.current?.clearCancelledLuma();
              dragControllerRef.current?.flushKeyboardLuma();
            }}
            onDoubleClick={() => {
              if (disabled) return;
              dragControllerRef.current?.dispose();
              if (Math.abs(vector.luma) >= WHEEL_EXACT_EPSILON) {
                onChange({ ...vector, luma: 0 });
              }
            }}
            className="st-range absolute inset-0 h-full w-full"
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-0.5 text-[10px] text-[var(--text-muted)] tabular-nums">
          <span>Y</span>
          <span className="break-words text-[var(--text-secondary)]">
            {formatSigned(displayedVector.luma, 2)}
          </span>
        </div>
      </div>

      {/* Compact RGB Offset Readout */}
      <div className="mt-0.5 grid w-full grid-cols-3 gap-0 text-center text-[10px] tracking-tighter tabular-nums text-[var(--text-muted)]">
        <span
          title={`R ${formatSigned(rgbOffset.r ?? 0, 2)}`}
          className="min-w-0 break-words text-[var(--axis-x-fg)]"
        >
          {formatSigned(rgbOffset.r ?? 0, 2)}
        </span>
        <span
          title={`G ${formatSigned(rgbOffset.g ?? 0, 2)}`}
          className="min-w-0 break-words text-[var(--axis-y-fg)]"
        >
          {formatSigned(rgbOffset.g ?? 0, 2)}
        </span>
        <span
          title={`B ${formatSigned(rgbOffset.b ?? 0, 2)}`}
          className="min-w-0 break-words text-[var(--axis-z-fg)]"
        >
          {formatSigned(rgbOffset.b ?? 0, 2)}
        </span>
      </div>
    </div>
  );
}

export interface PhotoColorWheelsPanelProps {
  studio: StudioStateController;
  project?: ProjectSnapshotDto_Serialize | null;
  wheels?: PhotoColorWheelsState;
  onChange?: (next: PhotoColorWheelsState, dto: ColorWheelsSpecDto) => void;
  onSyncColorWheels?: (input: SetColorWheelsInput) => void | Promise<void>;
}

interface PanelFeedback {
  readonly tone: "ok" | "error";
  readonly text: string;
}

type PrecisionField = "x" | "y" | "luma";
type FocusedFieldId = "x" | "y" | "luma" | "name" | "note" | "search" | "share" | null;

const DISABLED_BTN_CLASS =
  "disabled:cursor-not-allowed disabled:border-[var(--select-border-disabled)] disabled:bg-[var(--select-bg-disabled)] disabled:text-[var(--select-fg-disabled)]";

const ACTION_BTN_CLASS = `flex min-h-[22px] min-w-0 items-center justify-center gap-1 break-words rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`;

const DUP_MODE_OPTIONS: readonly {
  readonly id: PhotoWheelsDuplicateMode;
  readonly label: string;
}[] = [
  { id: "skip", label: "スキップ" },
  { id: "overwrite", label: "上書き" },
  { id: "rename", label: "別名追加" },
] as const;

function cloneWheelsState(wheels: PhotoColorWheelsState): PhotoColorWheelsState {
  return {
    lift: { ...wheels.lift },
    gamma: { ...wheels.gamma },
    gain: { ...wheels.gain },
  };
}

function guardButtonRepeat(e: ReactKeyboardEvent<HTMLButtonElement>): boolean {
  if (isImeComposingKeyEvent(e)) {
    return true;
  }
  if (e.repeat && (e.key === "Enter" || e.key === " ")) {
    e.preventDefault();
    e.stopPropagation();
    return true;
  }
  return false;
}

export function PhotoColorWheelsPanel({
  studio,
  project: projectProp,
  wheels: controlledWheels,
  onChange,
  onSyncColorWheels,
}: PhotoColorWheelsPanelProps) {
  const uid = useId().replace(/:/g, "");
  const effectiveProject = projectProp !== undefined ? projectProp : studio.project;
  const projectKey = effectiveProject?.id ?? "__none__";
  const [localByProject, setLocalByProject] = useState<Record<string, PhotoColorWheelsState>>({});
  const presetStore = usePhotoWheelsPresetStore();

  const [undoPast, setUndoPast] = useState<readonly PhotoColorWheelsState[]>([]);
  const [undoFuture, setUndoFuture] = useState<readonly PhotoColorWheelsState[]>([]);
  const [slotA, setSlotA] = useState<PhotoColorWheelsState | null>(null);
  const [slotB, setSlotB] = useState<PhotoColorWheelsState | null>(null);
  const [activeSlot, setActiveSlot] = useState<"a" | "b" | null>(null);

  const [precisionTarget, setPrecisionTarget] = useState<PhotoColorWheelId>("lift");
  const [precisionDrafts, setPrecisionDrafts] = useState<Partial<Record<PrecisionField, string>>>(
    {},
  );
  const [precisionErrors, setPrecisionErrors] = useState<Partial<Record<PrecisionField, string>>>(
    {},
  );

  const [lookNameInput, setLookNameInput] = useState<string>("");
  const [lookNameError, setLookNameError] = useState<string | null>(null);
  const [lookNoteInput, setLookNoteInput] = useState<string>("");
  const [lookNoteError, setLookNoteError] = useState<string | null>(null);
  const [lookSearch, setLookSearch] = useState<string>("");
  const [appliedLookSearch, setAppliedLookSearch] = useState<string>("");
  const [lookSearchError, setLookSearchError] = useState<string | null>(null);
  const [favoritesOnly, setFavoritesOnly] = useState<boolean>(false);

  const [shareOpen, setShareOpen] = useState<boolean>(false);
  const [shareText, setShareText] = useState<string>("");
  const [shareError, setShareError] = useState<string | null>(null);
  const [duplicateMode, setDuplicateMode] = useState<PhotoWheelsDuplicateMode>("skip");
  const [feedback, setFeedback] = useState<PanelFeedback | null>(null);
  const [focusedField, setFocusedField] = useState<FocusedFieldId>(null);

  const activeWheels = useMemo<PhotoColorWheelsState>(() => {
    if (controlledWheels) return controlledWheels;
    const localOverride = localByProject[projectKey];
    if (localOverride) return localOverride;
    return fromColorWheelsSpecDto(effectiveProject?.colorWheels);
  }, [controlledWheels, effectiveProject?.colorWheels, localByProject, projectKey]);

  const lastEmittedRef = useRef<PhotoColorWheelsState | null>(null);
  const latestWheelsRef = useRef<PhotoColorWheelsState>(activeWheels);
  const prevProjectKeyRef = useRef<string>(projectKey);
  const latestUndoPastRef = useRef(undoPast);
  const latestUndoFutureRef = useRef(undoFuture);
  const latestSlotARef = useRef(slotA);
  const latestSlotBRef = useRef(slotB);
  const latestActiveSlotRef = useRef(activeSlot);
  const latestLocalByProjectRef = useRef(localByProject);
  const latestOnChangeRef = useRef(onChange);
  const latestOnSyncRef = useRef(onSyncColorWheels);
  const latestPrecisionTargetRef = useRef(precisionTarget);
  const latestPrecisionDraftsRef = useRef(precisionDrafts);
  const latestShareTextRef = useRef(shareText);
  const latestShareOpenRef = useRef(shareOpen);
  const latestLookNameRef = useRef(lookNameInput);
  const latestLookNoteRef = useRef(lookNoteInput);

  latestWheelsRef.current = activeWheels;
  latestUndoPastRef.current = undoPast;
  latestUndoFutureRef.current = undoFuture;
  latestSlotARef.current = slotA;
  latestSlotBRef.current = slotB;
  latestActiveSlotRef.current = activeSlot;
  latestLocalByProjectRef.current = localByProject;
  latestOnChangeRef.current = onChange;
  latestOnSyncRef.current = onSyncColorWheels;
  latestPrecisionTargetRef.current = precisionTarget;
  latestPrecisionDraftsRef.current = precisionDrafts;
  latestShareTextRef.current = shareText;
  latestShareOpenRef.current = shareOpen;
  latestLookNameRef.current = lookNameInput;
  latestLookNoteRef.current = lookNoteInput;

  const focusedFieldRef = useRef<FocusedFieldId>(null);
  const revertingRef = useRef(false);
  const commitGenRef = useRef(0);
  const mountedRef = useRef(true);
  const activeLocksRef = useRef<Set<string>>(new Set());
  const pendingObjectUrlsRef = useRef<Set<string>>(new Set());
  const pendingTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const precisionXRef = useRef<HTMLInputElement>(null);
  const precisionYRef = useRef<HTMLInputElement>(null);
  const precisionLumaRef = useRef<HTMLInputElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const shareTextareaRef = useRef<HTMLTextAreaElement>(null);

  const revokeObjectUrlNow = useCallback((url: string) => {
    pendingObjectUrlsRef.current.delete(url);
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore revoke errors
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const timer of pendingTimersRef.current) {
        clearTimeout(timer);
      }
      pendingTimersRef.current.clear();
      for (const url of pendingObjectUrlsRef.current) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore revoke errors
        }
      }
      pendingObjectUrlsRef.current.clear();
    };
  }, []);

  const runLocked = useCallback((op: string, targetId: string, fn: () => void): boolean => {
    const key = `${op}::${targetId}`;
    if (activeLocksRef.current.has(key)) return false;
    activeLocksRef.current.add(key);
    try {
      fn();
    } finally {
      queueMicrotask(() => {
        activeLocksRef.current.delete(key);
      });
    }
    return true;
  }, []);

  const runLockedAsync = useCallback(
    async (op: string, targetId: string, fn: () => Promise<void>): Promise<boolean> => {
      const key = `${op}::${targetId}`;
      if (activeLocksRef.current.has(key)) return false;
      activeLocksRef.current.add(key);
      try {
        await fn();
      } finally {
        queueMicrotask(() => {
          activeLocksRef.current.delete(key);
        });
      }
      return true;
    },
    [],
  );

  // Isolate Undo/Redo, A/B snapshots, drafts, errors, and drawer state across projects.
  useEffect(() => {
    const projectChanged = prevProjectKeyRef.current !== projectKey;
    prevProjectKeyRef.current = projectKey;
    const emitted = lastEmittedRef.current;
    if (projectChanged) {
      commitGenRef.current += 1;
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      setPrecisionTarget("lift");
      setPrecisionDrafts({});
      setPrecisionErrors({});
      setLookNameInput("");
      setLookNameError(null);
      setLookNoteInput("");
      setLookNoteError(null);
      setLookSearch("");
      setAppliedLookSearch("");
      setLookSearchError(null);
      setFavoritesOnly(false);
      setShareOpen(false);
      setShareText("");
      setShareError(null);
      setDuplicateMode("skip");
      setFeedback(null);
      focusedFieldRef.current = null;
      setFocusedField(null);
    } else if (emitted !== null && !areColorWheelsEqual(activeWheels, emitted)) {
      setUndoPast([]);
      setUndoFuture([]);
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      const focused = focusedFieldRef.current;
      setPrecisionDrafts((prev) => {
        const next: Partial<Record<PrecisionField, string>> = {};
        if (focused === "x" && prev.x !== undefined) next.x = prev.x;
        if (focused === "y" && prev.y !== undefined) next.y = prev.y;
        if (focused === "luma" && prev.luma !== undefined) next.luma = prev.luma;
        latestPrecisionDraftsRef.current = next;
        return next;
      });
      setPrecisionErrors((prev) => {
        const next: Partial<Record<PrecisionField, string>> = {};
        if (focused === "x" && prev.x !== undefined) next.x = prev.x;
        if (focused === "y" && prev.y !== undefined) next.y = prev.y;
        if (focused === "luma" && prev.luma !== undefined) next.luma = prev.luma;
        return next;
      });
    }
    lastEmittedRef.current = cloneWheelsState(activeWheels);
  }, [activeWheels, projectKey]);

  const revertFocusedField = useCallback(
    (field: FocusedFieldId) => {
      if (!field) return;
      revertingRef.current = true;
      try {
        if (field === "x" || field === "y" || field === "luma") {
          const nextDrafts = { ...latestPrecisionDraftsRef.current };
          delete nextDrafts[field];
          latestPrecisionDraftsRef.current = nextDrafts;
          setPrecisionDrafts(nextDrafts);
          setPrecisionErrors((prev) => {
            if (!(field in prev)) return prev;
            const next = { ...prev };
            delete next[field];
            return next;
          });
          const refMap: Record<PrecisionField, HTMLInputElement | null> = {
            x: precisionXRef.current,
            y: precisionYRef.current,
            luma: precisionLumaRef.current,
          };
          refMap[field]?.blur();
        } else if (field === "name") {
          setLookNameError(null);
          nameInputRef.current?.blur();
        } else if (field === "note") {
          setLookNoteError(null);
          noteInputRef.current?.blur();
        } else if (field === "search") {
          setLookSearch(appliedLookSearch);
          setLookSearchError(null);
          searchInputRef.current?.blur();
        } else if (field === "share") {
          setShareError(null);
          shareTextareaRef.current?.blur();
        }
        focusedFieldRef.current = null;
        setFocusedField(null);
      } finally {
        queueMicrotask(() => {
          revertingRef.current = false;
        });
      }
    },
    [appliedLookSearch],
  );

  const revertFocusedFieldRef = useRef(revertFocusedField);
  revertFocusedFieldRef.current = revertFocusedField;

  // LIFO Escape registration: 1) share drawer (registered while open)
  useEffect(() => {
    if (!shareOpen) return;
    return registerModalEscapeHandler(() => {
      setShareOpen(false);
    });
  }, [shareOpen]);

  // LIFO Escape registration: 2) focused input field (registered above drawer)
  useEffect(() => {
    if (!focusedField) return;
    return registerModalEscapeHandler(() => {
      revertFocusedFieldRef.current(focusedFieldRef.current);
    });
  }, [focusedField]);

  const isNeutral = areColorWheelsEqual(activeWheels, createDefaultPhotoColorWheels());
  const disabled = !effectiveProject;

  // Release isolated field focus Escape registration when panel becomes disabled
  useEffect(() => {
    if (!disabled) return;
    if (focusedFieldRef.current !== null) {
      focusedFieldRef.current = null;
      setFocusedField(null);
    }
  }, [disabled]);

  const commitWheels = (
    next: PhotoColorWheelsState,
    options?: {
      recordUndo?: boolean;
      overrideUndoPast?: readonly PhotoColorWheelsState[];
      overrideUndoFuture?: readonly PhotoColorWheelsState[];
      overrideSlotA?: PhotoColorWheelsState | null;
      overrideSlotB?: PhotoColorWheelsState | null;
      overrideActiveSlot?: "a" | "b" | null;
      successFeedback?: string;
    },
  ): boolean => {
    const recordUndo = options?.recordUndo ?? true;
    const before = latestWheelsRef.current;
    if (areColorWheelsEqual(next, before)) return false;

    const prevUndoPast = latestUndoPastRef.current;
    const prevUndoFuture = latestUndoFutureRef.current;
    const prevSlotA = latestSlotARef.current;
    const prevSlotB = latestSlotBRef.current;
    const prevActiveSlot = latestActiveSlotRef.current;
    const prevLocalByProject = latestLocalByProjectRef.current;
    const prevLastEmitted = lastEmittedRef.current;

    const gen = commitGenRef.current + 1;
    commitGenRef.current = gen;

    const rollbackWithAlert = (errMsg: string, isStale: boolean) => {
      if (!mountedRef.current) return;
      if (isStale) {
        setFeedback({ tone: "error", text: errMsg });
        return;
      }
      lastEmittedRef.current = prevLastEmitted ? cloneWheelsState(prevLastEmitted) : null;
      latestWheelsRef.current = cloneWheelsState(before);
      latestUndoPastRef.current = prevUndoPast;
      latestUndoFutureRef.current = prevUndoFuture;
      latestSlotARef.current = prevSlotA;
      latestSlotBRef.current = prevSlotB;
      latestActiveSlotRef.current = prevActiveSlot;
      setUndoPast(prevUndoPast);
      setUndoFuture(prevUndoFuture);
      setSlotA(prevSlotA);
      setSlotB(prevSlotB);
      setActiveSlot(prevActiveSlot);
      if (!controlledWheels) {
        latestLocalByProjectRef.current = prevLocalByProject;
        setLocalByProject(prevLocalByProject);
      }
      let compNote = "";
      if (latestOnChangeRef.current) {
        try {
          latestOnChangeRef.current(cloneWheelsState(before), toColorWheelsSpecDto(before));
        } catch {
          compNote = "（親状態の補償通知も失敗しました）";
        }
      }
      setFeedback({ tone: "error", text: `${errMsg}${compNote}` });
    };

    const nextUndoPast =
      options?.overrideUndoPast ??
      (recordUndo
        ? [...prevUndoPast, cloneWheelsState(before)].slice(-PHOTO_WHEELS_UNDO_LIMIT)
        : prevUndoPast);
    const nextUndoFuture = options?.overrideUndoFuture ?? (recordUndo ? [] : prevUndoFuture);
    const nextSlotA = options?.overrideSlotA !== undefined ? options.overrideSlotA : prevSlotA;
    const nextSlotB = options?.overrideSlotB !== undefined ? options.overrideSlotB : prevSlotB;
    const nextActiveSlot =
      options?.overrideActiveSlot !== undefined ? options.overrideActiveSlot : prevActiveSlot;

    lastEmittedRef.current = cloneWheelsState(next);
    setUndoPast(nextUndoPast);
    setUndoFuture(nextUndoFuture);
    setSlotA(nextSlotA);
    setSlotB(nextSlotB);
    setActiveSlot(nextActiveSlot);
    if (!controlledWheels) {
      const nextLocal = {
        ...prevLocalByProject,
        [projectKey]: cloneWheelsState(next),
      };
      latestLocalByProjectRef.current = nextLocal;
      setLocalByProject(nextLocal);
    }
    latestWheelsRef.current = cloneWheelsState(next);
    latestUndoPastRef.current = nextUndoPast;
    latestUndoFutureRef.current = nextUndoFuture;
    latestSlotARef.current = nextSlotA;
    latestSlotBRef.current = nextSlotB;
    latestActiveSlotRef.current = nextActiveSlot;

    const dto = toColorWheelsSpecDto(next);
    try {
      latestOnChangeRef.current?.(cloneWheelsState(next), dto);
    } catch {
      rollbackWithAlert("カラーホイール変更の反映に失敗したため、直前の状態に戻しました。", false);
      return false;
    }

    if (effectiveProject) {
      const syncFn = latestOnSyncRef.current;
      if (syncFn) {
        try {
          const maybePromise = syncFn(toSetColorWheelsInput(effectiveProject.id, next));
          if (maybePromise && typeof (maybePromise as Promise<void>).then === "function") {
            void (maybePromise as Promise<void>).catch(() => {
              const isStale = commitGenRef.current !== gen;
              rollbackWithAlert(
                isStale
                  ? "以前のカラーホイール同期に失敗しました（その後の最新操作は保持しているため、直前の状態へは戻していません）。"
                  : "カラーホイール同期に失敗したため、直前の状態に戻しました。",
                isStale,
              );
            });
          }
        } catch {
          rollbackWithAlert("カラーホイール同期に失敗したため、直前の状態に戻しました。", false);
          return false;
        }
      } else if (studio.clientMode === "tauri") {
        void executeSetPhotoColorWheels(effectiveProject.id, next);
      }
    }

    if (options?.successFeedback) {
      setFeedback({ tone: "ok", text: options.successFeedback });
    }
    return true;
  };

  const handleWheelChange = (wheelId: PhotoColorWheelId, nextVector: PhotoWheelVector) => {
    commitWheels(updatePhotoColorWheel(latestWheelsRef.current, wheelId, nextVector));
  };

  const handleWheelReset = (wheelId: PhotoColorWheelId) => {
    runLocked("resetWheel", wheelId, () => {
      if (areWheelVectorsEqual(latestWheelsRef.current[wheelId], ZERO_PHOTO_WHEEL_VECTOR)) return;
      commitWheels(resetSinglePhotoColorWheel(latestWheelsRef.current, wheelId));
    });
  };

  const handleResetAll = () => {
    runLocked("resetAll", projectKey, () => {
      if (areColorWheelsEqual(latestWheelsRef.current, createDefaultPhotoColorWheels())) return;
      commitWheels(createDefaultPhotoColorWheels());
    });
  };

  const handleUndo = () => {
    runLocked("undo", projectKey, () => {
      const past = latestUndoPastRef.current;
      if (disabled || past.length === 0) return;
      const target = past[past.length - 1];
      const nextPast = past.slice(0, -1);
      const nextFuture = [
        cloneWheelsState(latestWheelsRef.current),
        ...latestUndoFutureRef.current,
      ].slice(0, PHOTO_WHEELS_UNDO_LIMIT);
      commitWheels(cloneWheelsState(target), {
        recordUndo: false,
        overrideUndoPast: nextPast,
        overrideUndoFuture: nextFuture,
        successFeedback: "直前のカラーホイール設定に戻しました。",
      });
    });
  };

  const handleRedo = () => {
    runLocked("redo", projectKey, () => {
      const future = latestUndoFutureRef.current;
      if (disabled || future.length === 0) return;
      const target = future[0];
      const nextFuture = future.slice(1);
      const nextPast = [
        ...latestUndoPastRef.current,
        cloneWheelsState(latestWheelsRef.current),
      ].slice(-PHOTO_WHEELS_UNDO_LIMIT);
      commitWheels(cloneWheelsState(target), {
        recordUndo: false,
        overrideUndoPast: nextPast,
        overrideUndoFuture: nextFuture,
        successFeedback: "取り消したカラーホイール設定をやり直しました。",
      });
    });
  };

  const handleCopy = () => {
    runLocked("copy", projectKey, () => {
      if (disabled) return;
      photoWheelsPresetActions.copyParams(latestWheelsRef.current as WheelsLookParams);
      setFeedback({ tone: "ok", text: "現在のカラーホイール設定をコピーしました。" });
    });
  };

  const handlePaste = () => {
    runLocked("paste", projectKey, () => {
      if (disabled || !presetStore.clipboard) return;
      commitWheels(cloneWheelsState(presetStore.clipboard.params), {
        successFeedback: "コピー済みのカラーホイール設定を貼り付けました。",
      });
    });
  };

  const handleCaptureSlotA = () => {
    runLocked("captureA", projectKey, () => {
      if (disabled) return;
      setSlotA(cloneWheelsState(latestWheelsRef.current));
      setSlotB(null);
      setActiveSlot("a");
      setFeedback({ tone: "ok", text: "現在の設定を案Aとして控えました。" });
    });
  };

  const handleToggleAb = () => {
    runLocked("toggleAb", projectKey, () => {
      const currentA = latestSlotARef.current;
      if (disabled || !currentA) return;
      if (latestActiveSlotRef.current === "a" && latestSlotBRef.current) {
        commitWheels(cloneWheelsState(latestSlotBRef.current), {
          overrideActiveSlot: "b",
          successFeedback: "案Bを表示中です。",
        });
        return;
      }
      if (
        latestActiveSlotRef.current === "a" &&
        areWheelsParamsEqual(currentA, latestWheelsRef.current)
      ) {
        setFeedback({ tone: "ok", text: "案Aと現在の設定に差分がありません。" });
        return;
      }
      const nextB = cloneWheelsState(latestWheelsRef.current);
      commitWheels(cloneWheelsState(currentA), {
        overrideSlotB: nextB,
        overrideActiveSlot: "a",
        successFeedback: "案Aを表示中です。",
      });
    });
  };

  const handleClearAb = () => {
    runLocked("clearAb", projectKey, () => {
      if (disabled) return;
      setSlotA(null);
      setSlotB(null);
      setActiveSlot(null);
      setFeedback({ tone: "ok", text: "2案比較の控えを解除しました。" });
    });
  };

  const validateAndCommitPrecisionField = (field: PrecisionField, rawDraft: string): boolean => {
    if (disabled) return false;
    if (containsControlOrInvisibleChar(rawDraft)) {
      setPrecisionErrors((prev) => ({
        ...prev,
        [field]: "制御文字・不可視文字は入力できません。",
      }));
      return false;
    }
    const normalized = normalizeNumericDraftText(rawDraft);
    if (!normalized || !STRICT_NUMBER_RE.test(normalized)) {
      setPrecisionErrors((prev) => ({
        ...prev,
        [field]: "有効な数値（-1〜1）を入力してください。",
      }));
      return false;
    }
    const parsed = Number(normalized);
    if (!Number.isFinite(parsed)) {
      setPrecisionErrors((prev) => ({
        ...prev,
        [field]: "有限な数値を入力してください。",
      }));
      return false;
    }
    if (parsed < -1 || parsed > 1) {
      setPrecisionErrors((prev) => ({
        ...prev,
        [field]: "値は -1〜1 の範囲で入力してください。",
      }));
      return false;
    }

    const wheelId = latestPrecisionTargetRef.current;
    const currentVec = latestWheelsRef.current[wheelId];
    const nextVec: PhotoWheelVector = { ...currentVec, [field]: roundTo(parsed, 3) };

    if (field === "x" || field === "y") {
      const partnerField: "x" | "y" = field === "x" ? "y" : "x";
      const partnerLabel = partnerField.toUpperCase();
      const partnerVal = currentVec[partnerField];
      const radius = Math.hypot(nextVec.x, nextVec.y);
      if (radius > 1 + 1e-9) {
        const maxAllowed = roundTo(Math.sqrt(Math.max(0, 1 - partnerVal * partnerVal)), 3);
        setPrecisionErrors((prev) => ({
          ...prev,
          [field]: `${partnerLabel} が ${formatPrecisionNumber(partnerVal)} のため ${field.toUpperCase()} は ±${formatPrecisionNumber(maxAllowed)} 以内で入力してください（円盤外は拒否）。`,
        }));
        return false;
      }
    }

    setPrecisionErrors((prev) => {
      if (!(field in prev)) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });

    if (!areWheelVectorsEqual(nextVec, currentVec)) {
      const ok = commitWheels(updatePhotoColorWheel(latestWheelsRef.current, wheelId, nextVec));
      if (!ok) return false;
    }
    const clearedDrafts = { ...latestPrecisionDraftsRef.current };
    delete clearedDrafts[field];
    latestPrecisionDraftsRef.current = clearedDrafts;
    setPrecisionDrafts(clearedDrafts);
    return true;
  };

  const handlePrecisionChange = (field: PrecisionField, value: string) => {
    latestPrecisionDraftsRef.current = { ...latestPrecisionDraftsRef.current, [field]: value };
    setPrecisionDrafts((prev) => ({ ...prev, [field]: value }));
    if (precisionErrors[field]) {
      setPrecisionErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  const handlePrecisionBlur = (field: PrecisionField) => {
    if (focusedFieldRef.current === field) {
      focusedFieldRef.current = null;
      setFocusedField(null);
    }
    if (revertingRef.current) return;
    const draft = latestPrecisionDraftsRef.current[field];
    if (draft === undefined) return;
    const ok = validateAndCommitPrecisionField(field, draft);
    if (!ok) {
      // blur 時は途中入力・範囲外を直前有効値へ復帰しエラーをクリアする
      const clearedDrafts = { ...latestPrecisionDraftsRef.current };
      delete clearedDrafts[field];
      latestPrecisionDraftsRef.current = clearedDrafts;
      setPrecisionDrafts(clearedDrafts);
      setPrecisionErrors((prev) => {
        if (!(field in prev)) return prev;
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  const handlePrecisionKeyDown = (
    e: ReactKeyboardEvent<HTMLInputElement>,
    field: PrecisionField,
  ) => {
    if (isImeComposingKeyEvent(e)) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.stopPropagation();
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      const draft =
        latestPrecisionDraftsRef.current[field] ??
        formatPrecisionNumber(latestWheelsRef.current[latestPrecisionTargetRef.current][field]);
      validateAndCommitPrecisionField(field, draft);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      revertFocusedField(field);
    }
  };

  const handleLookNameChange = (value: string) => {
    latestLookNameRef.current = value;
    setLookNameInput(value);
    setLookNameError(validateLookFieldText(value, "ルック名", LOOK_NAME_MAX_LEN, false));
  };

  const handleLookNoteChange = (value: string) => {
    latestLookNoteRef.current = value;
    setLookNoteInput(value);
    setLookNoteError(validateLookFieldText(value, "用途メモ", LOOK_NOTE_MAX_LEN, false));
  };

  const handleLookSearchChange = (value: string) => {
    setLookSearch(value);
    const err = validateLookFieldText(value, "検索語", LOOK_SEARCH_MAX_LEN, false);
    setLookSearchError(err);
    if (!err) {
      setAppliedLookSearch(value);
    }
  };

  const handleSaveLook = () => {
    runLocked("saveLook", projectKey, () => {
      if (disabled) return;
      const curName = latestLookNameRef.current;
      const curNote = latestLookNoteRef.current;
      const nameErr = validateLookFieldText(curName, "ルック名", LOOK_NAME_MAX_LEN, true);
      const noteErr = validateLookFieldText(curNote, "用途メモ", LOOK_NOTE_MAX_LEN, false);
      setLookNameError(nameErr);
      setLookNoteError(noteErr);
      if (nameErr || noteErr) {
        setFeedback({ tone: "error", text: nameErr ?? noteErr ?? "入力内容を確認してください。" });
        return;
      }
      const result = photoWheelsPresetActions.saveLook(
        curName,
        curNote,
        latestWheelsRef.current as WheelsLookParams,
      );
      if (!result.ok || !result.look) {
        setFeedback({ tone: "error", text: result.error ?? "ルックを保存できませんでした。" });
        return;
      }
      const persistErr = verifyWheelsPersistedState(getPhotoWheelsPresetStoreState().looks);
      if (persistErr) {
        setFeedback({ tone: "error", text: persistErr });
        return;
      }
      latestLookNameRef.current = "";
      latestLookNoteRef.current = "";
      setLookNameInput("");
      setLookNoteInput("");
      setLookNameError(null);
      setLookNoteError(null);
      setFeedback({ tone: "ok", text: `自作ルック「${result.look.name}」を保存しました。` });
    });
  };

  const handleApplyLook = (look: PhotoWheelsCustomLook) => {
    runLocked("applyLook", look.id, () => {
      if (disabled) return;
      commitWheels(cloneWheelsState(look.params), {
        successFeedback: `自作ルック「${look.name}」を適用しました。`,
      });
    });
  };

  const handleToggleFavorite = (look: PhotoWheelsCustomLook) => {
    runLocked("toggleFavorite", look.id, () => {
      if (disabled) return;
      const fav = photoWheelsPresetActions.toggleFavorite(look.id);
      const persistErr = verifyWheelsPersistedState(getPhotoWheelsPresetStoreState().looks);
      if (persistErr) {
        setFeedback({ tone: "error", text: persistErr });
        return;
      }
      setFeedback({
        tone: "ok",
        text: fav
          ? `「${look.name}」をお気に入りに固定しました。`
          : `「${look.name}」のお気に入りを解除しました。`,
      });
    });
  };

  const handleDeleteLook = (look: PhotoWheelsCustomLook) => {
    runLocked("deleteLook", look.id, () => {
      if (disabled) return;
      if (photoWheelsPresetActions.deleteLook(look.id)) {
        const persistErr = verifyWheelsPersistedState(getPhotoWheelsPresetStoreState().looks);
        if (persistErr) {
          setFeedback({ tone: "error", text: persistErr });
          return;
        }
        setFeedback({ tone: "ok", text: `自作ルック「${look.name}」を削除しました。` });
      }
    });
  };

  const handleExportPack = () => {
    runLocked("exportPack", projectKey, () => {
      if (disabled) return;
      const exported = exportPhotoWheelsPackJson(presetStore.looks);
      if (!exported.ok || !exported.json) {
        setShareError(exported.error ?? "書き出しに失敗しました。");
        setFeedback({ tone: "error", text: exported.error ?? "書き出しに失敗しました。" });
        return;
      }
      const bytes = utf8ByteLength(exported.json);
      if (bytes > JSON_MAX_UTF8_BYTES) {
        const msg = `書き出しデータ（${bytes.toLocaleString()} バイト）が取り込み上限（1 MiB）を超えています。`;
        setShareError(msg);
        setFeedback({ tone: "error", text: msg });
        return;
      }
      const hazard = hasRawJsonKeyHazard(exported.json);
      if (hazard) {
        setShareError(hazard);
        setFeedback({ tone: "error", text: hazard });
        return;
      }
      latestShareTextRef.current = exported.json;
      setShareText(exported.json);
      setShareError(null);
      setFeedback({
        tone: "ok",
        text: `自作ルック ${exported.count ?? 0}件を共有用データに書き出しました。`,
      });
    });
  };

  const handleCopyShareText = () => {
    void runLockedAsync("copyShare", projectKey, async () => {
      if (disabled) return;
      const text = latestShareTextRef.current;
      if (!text.trim()) {
        const msg = "複製する共有データがありません。先に「書出」または貼り付けを行ってください。";
        setShareError(msg);
        setFeedback({ tone: "error", text: msg });
        return;
      }
      const clipboard = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
      if (!clipboard || typeof clipboard.writeText !== "function") {
        const msg =
          "お使いの環境はクリップボード複製に対応していません。下の欄から手動でコピーしてください。";
        setShareError(msg);
        setFeedback({ tone: "error", text: msg });
        return;
      }
      try {
        await clipboard.writeText(text);
        if (!mountedRef.current) return;
        setShareError(null);
        setFeedback({ tone: "ok", text: "共有データをクリップボードへ複製しました。" });
      } catch {
        if (!mountedRef.current) return;
        const msg = "クリップボードへの複製に失敗しました。下の欄から手動でコピーしてください。";
        setShareError(msg);
        setFeedback({ tone: "error", text: msg });
      }
    });
  };

  const handleDownloadShareText = () => {
    runLocked("downloadShare", projectKey, () => {
      if (disabled) {
        setFeedback({ tone: "error", text: "プロジェクト未選択のためファイル保存できません。" });
        return;
      }
      const text = latestShareTextRef.current;
      if (!text.trim()) {
        const msg = "保存する共有データがありません。先に「書出」または貼り付けを行ってください。";
        setShareError(msg);
        setFeedback({ tone: "error", text: msg });
        return;
      }
      if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        const msg = "お使いの環境はファイル保存に対応していません。";
        setShareError(msg);
        setFeedback({ tone: "error", text: msg });
        return;
      }
      let objectUrl: string | null = null;
      let anchor: HTMLAnchorElement | null = null;
      let started = false;
      try {
        const blob = new Blob([text], { type: "application/json;charset=utf-8" });
        objectUrl = URL.createObjectURL(blob);
        pendingObjectUrlsRef.current.add(objectUrl);
        anchor = document.createElement("a");
        anchor.href = objectUrl;
        anchor.download = "photo-color-wheels-looks.json";
        anchor.rel = "noopener";
        anchor.style.display = "none";
        document.body.appendChild(anchor);
        anchor.click();
        started = true;
        const urlToRevoke = objectUrl;
        const timer = setTimeout(() => {
          pendingTimersRef.current.delete(timer);
          revokeObjectUrlNow(urlToRevoke);
        }, 1000);
        pendingTimersRef.current.add(timer);
        setShareError(null);
        setFeedback({ tone: "ok", text: "共有データのダウンロードを開始しました。" });
      } catch {
        if (objectUrl && !started) {
          revokeObjectUrlNow(objectUrl);
        }
        const msg = "ファイル保存の開始に失敗しました。";
        setShareError(msg);
        setFeedback({ tone: "error", text: msg });
      } finally {
        if (anchor?.parentNode) {
          try {
            anchor.parentNode.removeChild(anchor);
          } catch {
            // Ignore remove errors
          }
        }
      }
    });
  };

  const handleImportPack = () => {
    runLocked("importPack", projectKey, () => {
      if (disabled) return;
      const gate = validateWheelsPackJsonStrict(latestShareTextRef.current);
      if (!gate.ok) {
        const err = gate.error ?? "共有データの検証に失敗しました。";
        setShareError(err);
        setFeedback({ tone: "error", text: err });
        return;
      }
      const result = photoWheelsPresetActions.importPackJson(
        latestShareTextRef.current,
        duplicateMode,
      );
      if (!result.ok) {
        const err = result.error ?? result.message;
        setShareError(err);
        setFeedback({ tone: "error", text: err });
        return;
      }
      const persistErr = verifyWheelsPersistedState(getPhotoWheelsPresetStoreState().looks);
      if (persistErr) {
        setShareError(persistErr);
        setFeedback({ tone: "error", text: persistErr });
        return;
      }
      const warnings: string[] = [];
      if (result.skipped > 0) warnings.push(`スキップ ${result.skipped}件`);
      if (result.adjusted > 0) warnings.push(`範囲補正 ${result.adjusted}件`);
      const suffix = warnings.length > 0 ? `（警告: ${warnings.join(" / ")}）` : "";
      setShareError(null);
      setFeedback({ tone: "ok", text: `${result.message}${suffix}` });
    });
  };

  const filteredLooks = useMemo(
    () => filterWheelsLooks(presetStore.looks, appliedLookSearch, favoritesOnly),
    [favoritesOnly, appliedLookSearch, presetStore.looks],
  );

  const abDiffCount = useMemo(() => {
    if (!slotA) return 0;
    if (activeSlot === "a" && slotB) {
      return countWheelsDiffFields(slotA, slotB);
    }
    return countWheelsDiffFields(slotA, activeWheels);
  }, [activeSlot, activeWheels, slotA, slotB]);

  const hasClipboard = presetStore.clipboard !== null;
  const activePrecisionVec = activeWheels[precisionTarget];
  const activePrecisionMeta =
    PHOTO_COLOR_WHEEL_SPECS.find((m) => m.id === precisionTarget) ?? PHOTO_COLOR_WHEEL_SPECS[0];

  const ids = {
    precisionXErr: `pw-px-err-${uid}`,
    precisionYErr: `pw-py-err-${uid}`,
    precisionLumaErr: `pw-pl-err-${uid}`,
    nameErr: `pw-name-err-${uid}`,
    noteErr: `pw-note-err-${uid}`,
    searchErr: `pw-search-err-${uid}`,
    shareErr: `pw-share-err-${uid}`,
  };

  return (
    <div data-testid="photo-color-wheels-panel" className="min-w-0 space-y-2 px-2 py-2">
      {/* Status & Global Reset Bar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span className="min-w-0 break-words text-[10px] font-medium text-[var(--text-secondary)]">
            3-way プライマリ
          </span>
          <span
            className={`rounded-[2px] px-1 py-0 text-[10px] font-medium ${
              isNeutral
                ? "border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
                : "border border-[var(--accent-focus)]/50 bg-[var(--accent-tint)] text-[var(--text-primary)]"
            }`}
          >
            {isNeutral ? "ニュートラル" : "調整中"}
          </span>
        </div>

        <button
          type="button"
          disabled={disabled || isNeutral}
          onClick={handleResetAll}
          onKeyDown={(e) => {
            guardButtonRepeat(e);
          }}
          aria-label="3-way カラーホイールをすべてリセット"
          title="Lift / Gamma / Gain をすべて初期化"
          className={`flex min-h-[20px] min-w-0 items-center gap-1 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--accent-focus)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
        >
          <RotateCcw className="h-2.5 w-2.5 shrink-0" />
          <span className="break-words">全リセット</span>
        </button>
      </div>

      {/* Compact History / Copy-Paste / A-B Compare / Share Toolbar */}
      <div
        data-testid="photo-wheels-ops-toolbar"
        className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5"
      >
        <div className="grid grid-cols-2 gap-1 sm:grid-cols-4">
          <button
            type="button"
            data-testid="photo-wheels-undo-btn"
            disabled={disabled || undoPast.length === 0}
            title="直前のカラーホイール設定に戻す"
            onClick={handleUndo}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            className={ACTION_BTN_CLASS}
          >
            <Undo2 className="h-2.5 w-2.5 shrink-0" />
            <span>戻す</span>
          </button>
          <button
            type="button"
            data-testid="photo-wheels-redo-btn"
            disabled={disabled || undoFuture.length === 0}
            title="取り消した設定をやり直す"
            onClick={handleRedo}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            className={ACTION_BTN_CLASS}
          >
            <Redo2 className="h-2.5 w-2.5 shrink-0" />
            <span>進む</span>
          </button>
          <button
            type="button"
            data-testid="photo-wheels-copy-btn"
            disabled={disabled}
            title="現在のカラーホイール設定をコピー"
            onClick={handleCopy}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            className={ACTION_BTN_CLASS}
          >
            <ClipboardCopy className="h-2.5 w-2.5 shrink-0" />
            <span>コピー</span>
          </button>
          <button
            type="button"
            data-testid="photo-wheels-paste-btn"
            disabled={disabled || !hasClipboard}
            title={hasClipboard ? "コピーした設定を貼り付け" : "先に設定をコピーしてください"}
            onClick={handlePaste}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            className={ACTION_BTN_CLASS}
          >
            <ClipboardPaste className="h-2.5 w-2.5 shrink-0" />
            <span>貼付</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            data-testid="photo-wheels-ab-capture-a-btn"
            disabled={disabled}
            onClick={handleCaptureSlotA}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            className={`flex-1 ${ACTION_BTN_CLASS}`}
          >
            <BookmarkPlus className="h-2.5 w-2.5 shrink-0" />
            <span>案A控え</span>
          </button>
          <button
            type="button"
            data-testid="photo-wheels-ab-switch-btn"
            disabled={disabled || !slotA}
            aria-pressed={activeSlot === "b"}
            onClick={handleToggleAb}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            className={`flex min-h-[22px] min-w-0 flex-1 items-center justify-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-semibold transition-colors ${
              slotA
                ? activeSlot === "b"
                  ? "border-[var(--tone-cyan-border)] bg-[var(--tone-cyan-bg)] text-[var(--tone-cyan-fg)]"
                  : "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <ArrowLeftRight className="h-2.5 w-2.5 shrink-0" />
            <span className="break-words">
              {slotA ? (activeSlot === "a" ? "案A中" : "案B中") : "A/B"}
            </span>
          </button>
          <button
            type="button"
            data-testid="photo-wheels-share-toggle-btn"
            aria-expanded={shareOpen}
            disabled={disabled}
            onClick={() => setShareOpen((prev) => !prev)}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            className={`flex min-h-[22px] min-w-0 items-center justify-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
              shareOpen
                ? "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Share2 className="h-2.5 w-2.5 shrink-0" />
            <span>共有</span>
          </button>
        </div>

        {slotA && (
          <div className="flex flex-wrap items-center justify-between gap-1 pt-0.5">
            <span
              data-testid="photo-wheels-ab-diff-badge"
              className="rounded-[2px] border border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] px-1.5 py-[1px] text-[10px] font-semibold text-[var(--tone-amber-fg)]"
            >
              差分 {abDiffCount}項目
            </span>
            <button
              type="button"
              data-testid="photo-wheels-ab-clear-btn"
              disabled={disabled}
              onClick={handleClearAb}
              onKeyDown={(e) => {
                guardButtonRepeat(e);
              }}
              className={`min-h-[18px] rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] px-1.5 text-[10px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] ${DISABLED_BTN_CLASS}`}
            >
              控え解除
            </button>
          </div>
        )}
      </div>

      {feedback && (
        <output
          data-testid="photo-wheels-feedback"
          role={feedback.tone === "error" ? "alert" : "status"}
          className={`block break-words rounded-[2px] border px-2 py-1 text-[10px] font-medium ${
            feedback.tone === "error"
              ? "border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)]"
              : "border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] text-[var(--tone-emerald-fg)]"
          }`}
        >
          {feedback.text}
        </output>
      )}

      {shareOpen && (
        <div
          data-testid="photo-wheels-exchange-drawer"
          className="space-y-1.5 rounded-[2px] border border-[var(--border-default)] bg-[var(--bg-panel)] p-1.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-1">
            <span className="min-w-0 break-words text-[10px] font-semibold text-[var(--text-primary)]">
              ルックパック共有
            </span>
            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="photo-wheels-export-pack-btn"
                disabled={disabled}
                onClick={handleExportPack}
                onKeyDown={(e) => {
                  guardButtonRepeat(e);
                }}
                className={ACTION_BTN_CLASS}
              >
                <Download className="h-2.5 w-2.5 shrink-0" />
                <span>書出</span>
              </button>
              <button
                type="button"
                data-testid="photo-wheels-copy-pack-btn"
                disabled={disabled}
                onClick={handleCopyShareText}
                onKeyDown={(e) => {
                  guardButtonRepeat(e);
                }}
                className={ACTION_BTN_CLASS}
              >
                <Copy className="h-2.5 w-2.5 shrink-0" />
                <span>複製</span>
              </button>
              <button
                type="button"
                data-testid="photo-wheels-download-pack-btn"
                disabled={disabled}
                onClick={handleDownloadShareText}
                onKeyDown={(e) => {
                  guardButtonRepeat(e);
                }}
                className={ACTION_BTN_CLASS}
              >
                <FileDown className="h-2.5 w-2.5 shrink-0" />
                <span>保存</span>
              </button>
              <button
                type="button"
                data-testid="photo-wheels-import-pack-btn"
                disabled={disabled}
                onClick={handleImportPack}
                onKeyDown={(e) => {
                  guardButtonRepeat(e);
                }}
                className={`flex min-h-[22px] min-w-0 items-center gap-1 rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
              >
                <Upload className="h-2.5 w-2.5 shrink-0" />
                <span>取込</span>
              </button>
            </div>
          </div>

          <fieldset
            className="m-0 flex flex-wrap items-center gap-1 border-0 p-0"
            aria-label="取り込み重複時の扱い"
          >
            <span className="text-[10px] text-[var(--text-muted)]">重複時:</span>
            {DUP_MODE_OPTIONS.map((mode) => {
              const selected = duplicateMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  data-testid={`photo-wheels-dup-mode-${mode.id}`}
                  aria-pressed={selected}
                  disabled={disabled}
                  onClick={() => setDuplicateMode(mode.id)}
                  onKeyDown={(e) => {
                    guardButtonRepeat(e);
                  }}
                  className={`rounded-[2px] border px-1.5 py-[1px] text-[10px] font-medium transition-colors ${
                    selected
                      ? "border-[var(--tone-blue-border)] bg-[var(--tone-blue-bg)] text-[var(--tone-blue-fg)]"
                      : "border-[var(--border-default)] bg-[var(--bg-subbar)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  } ${DISABLED_BTN_CLASS}`}
                >
                  {mode.label}
                </button>
              );
            })}
          </fieldset>

          <textarea
            ref={shareTextareaRef}
            data-testid="photo-wheels-exchange-textarea"
            value={shareText}
            disabled={disabled}
            rows={4}
            aria-invalid={shareError ? "true" : undefined}
            aria-describedby={shareError ? ids.shareErr : undefined}
            onFocus={() => {
              focusedFieldRef.current = "share";
              setFocusedField("share");
            }}
            onBlur={() => {
              if (focusedFieldRef.current === "share") {
                focusedFieldRef.current = null;
                setFocusedField(null);
              }
            }}
            onChange={(e) => {
              const nextText = e.currentTarget.value;
              latestShareTextRef.current = nextText;
              setShareText(nextText);
              if (shareError) setShareError(null);
            }}
            onKeyDown={(e) => {
              if (isImeComposingKeyEvent(e)) return;
              if (e.key === "Delete" || e.key === "Backspace") {
                e.stopPropagation();
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (e.repeat) return;
                revertFocusedField("share");
              }
            }}
            placeholder="共有用データを貼付、または「書出」で生成"
            aria-label="カラーホイールルック共有データ"
            className={`w-full resize-y rounded-[2px] border bg-[var(--bg-surface)] p-1.5 font-timecode text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${
              shareError ? "border-[var(--btn-danger-border)]" : "border-[var(--border-default)]"
            } ${DISABLED_BTN_CLASS}`}
          />
          {shareError && (
            <p
              id={ids.shareErr}
              role="alert"
              className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
            >
              {shareError}
            </p>
          )}
        </div>
      )}

      {/* 3-Way Lift / Gamma / Gain Interactive SVG Wheels */}
      <div className="grid grid-cols-3 gap-1">
        {PHOTO_COLOR_WHEEL_SPECS.map((meta) => (
          <SinglePhotoColorWheel
            key={meta.id}
            meta={meta}
            vector={activeWheels[meta.id]}
            projectKey={projectKey}
            disabled={disabled}
            onChange={(nextVec) => handleWheelChange(meta.id, nextVec)}
            onReset={() => handleWheelReset(meta.id)}
          />
        ))}
      </div>

      {/* Precision Numeric Input Controls */}
      <div
        data-testid="photo-wheels-precision-section"
        className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span className="min-w-0 break-words text-[10px] font-medium text-[var(--text-secondary)]">
            精密入力（±1）
          </span>
          <div
            className="flex flex-wrap items-center gap-1"
            role="tablist"
            aria-label="精密入力対象ホイール"
          >
            {PHOTO_COLOR_WHEEL_SPECS.map((meta) => {
              const selected = precisionTarget === meta.id;
              return (
                <button
                  key={meta.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  data-testid={`photo-wheels-precision-target-${meta.id}`}
                  disabled={disabled}
                  onClick={() => {
                    setPrecisionTarget(meta.id);
                    setPrecisionDrafts({});
                    setPrecisionErrors({});
                  }}
                  onKeyDown={(e) => {
                    guardButtonRepeat(e);
                  }}
                  className={`rounded-[2px] border px-1.5 py-[1px] text-[10px] font-medium transition-colors ${
                    selected
                      ? "border-[var(--accent-focus)] bg-[var(--accent-tint)] text-[var(--text-primary)]"
                      : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  } ${DISABLED_BTN_CLASS}`}
                >
                  {meta.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1">
          {(["x", "y", "luma"] as const).map((field) => {
            const label = field === "x" ? "X" : field === "y" ? "Y" : "輝度";
            const errMsg = precisionErrors[field];
            const errId =
              field === "x"
                ? ids.precisionXErr
                : field === "y"
                  ? ids.precisionYErr
                  : ids.precisionLumaErr;
            const inputRef =
              field === "x" ? precisionXRef : field === "y" ? precisionYRef : precisionLumaRef;
            const testId = `photo-wheels-precision-${field}-input`;
            const value =
              precisionDrafts[field] !== undefined
                ? precisionDrafts[field]
                : formatPrecisionNumber(activePrecisionVec[field]);
            return (
              <label key={field} className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[10px] text-[var(--text-muted)]">
                  {activePrecisionMeta.label} {label}
                </span>
                <input
                  ref={inputRef}
                  type="text"
                  inputMode="decimal"
                  data-testid={testId}
                  value={value}
                  disabled={disabled}
                  aria-label={`${activePrecisionMeta.label} ${label}`}
                  aria-invalid={errMsg ? "true" : undefined}
                  aria-describedby={errMsg ? errId : undefined}
                  onFocus={() => {
                    focusedFieldRef.current = field;
                    setFocusedField(field);
                  }}
                  onChange={(e) => handlePrecisionChange(field, e.currentTarget.value)}
                  onBlur={() => handlePrecisionBlur(field)}
                  onKeyDown={(e) => handlePrecisionKeyDown(e, field)}
                  className={`h-[22px] w-full min-w-0 rounded-[2px] border bg-[var(--bg-surface)] px-1 text-[10px] font-timecode text-[var(--text-primary)] tabular-nums focus:border-[var(--accent-focus)] focus:outline-none [appearance:textfield] ${
                    errMsg ? "border-[var(--btn-danger-border)]" : "border-[var(--border-default)]"
                  } ${DISABLED_BTN_CLASS}`}
                />
              </label>
            );
          })}
        </div>

        {(["x", "y", "luma"] as const).map((field) => {
          const errMsg = precisionErrors[field];
          if (!errMsg) return null;
          const errId =
            field === "x"
              ? ids.precisionXErr
              : field === "y"
                ? ids.precisionYErr
                : ids.precisionLumaErr;
          return (
            <p
              key={errId}
              id={errId}
              role="alert"
              className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
            >
              {errMsg}
            </p>
          );
        })}
      </div>

      {/* Custom Looks */}
      <div
        data-testid="photo-wheels-custom-looks-section"
        className="space-y-1.5 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-1.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-1">
          <span className="min-w-0 break-words text-[10px] font-semibold text-[var(--text-primary)]">
            自作カラールック
          </span>
          <span
            data-testid="photo-wheels-custom-count"
            className="rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-1.5 py-[1px] font-timecode text-[10px] text-[var(--text-secondary)]"
          >
            {presetStore.looks.length} 件
          </span>
        </div>

        <div className="space-y-1">
          <input
            ref={nameInputRef}
            type="text"
            data-testid="photo-wheels-save-name-input"
            value={lookNameInput}
            disabled={disabled}
            aria-invalid={lookNameError ? "true" : undefined}
            aria-describedby={lookNameError ? ids.nameErr : undefined}
            onFocus={() => {
              focusedFieldRef.current = "name";
              setFocusedField("name");
            }}
            onBlur={() => {
              if (focusedFieldRef.current === "name") {
                focusedFieldRef.current = null;
                setFocusedField(null);
              }
            }}
            onChange={(e) => handleLookNameChange(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (isImeComposingKeyEvent(e)) return;
              if (e.key === "Delete" || e.key === "Backspace") {
                e.stopPropagation();
                return;
              }
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                if (e.repeat) return;
                handleSaveLook();
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (e.repeat) return;
                revertFocusedField("name");
              }
            }}
            placeholder="ルック名（例: 夕景ティール&オレンジ）"
            aria-label="保存するルック名"
            className={`h-[22px] w-full rounded-[2px] border bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${
              lookNameError ? "border-[var(--btn-danger-border)]" : "border-[var(--border-default)]"
            } ${DISABLED_BTN_CLASS}`}
          />
          {lookNameError && (
            <p
              id={ids.nameErr}
              role="alert"
              className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
            >
              {lookNameError}
            </p>
          )}
          <input
            ref={noteInputRef}
            type="text"
            data-testid="photo-wheels-save-note-input"
            value={lookNoteInput}
            disabled={disabled}
            aria-invalid={lookNoteError ? "true" : undefined}
            aria-describedby={lookNoteError ? ids.noteErr : undefined}
            onFocus={() => {
              focusedFieldRef.current = "note";
              setFocusedField("note");
            }}
            onBlur={() => {
              if (focusedFieldRef.current === "note") {
                focusedFieldRef.current = null;
                setFocusedField(null);
              }
            }}
            onChange={(e) => handleLookNoteChange(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (isImeComposingKeyEvent(e)) return;
              if (e.key === "Delete" || e.key === "Backspace") {
                e.stopPropagation();
                return;
              }
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                if (e.repeat) return;
                handleSaveLook();
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                if (e.repeat) return;
                revertFocusedField("note");
              }
            }}
            placeholder="用途メモ（例: 逆光ポートレート向け）"
            aria-label="保存するルックメモ"
            className={`h-[22px] w-full rounded-[2px] border bg-[var(--bg-surface)] px-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${
              lookNoteError ? "border-[var(--btn-danger-border)]" : "border-[var(--border-default)]"
            } ${DISABLED_BTN_CLASS}`}
          />
          {lookNoteError && (
            <p
              id={ids.noteErr}
              role="alert"
              className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
            >
              {lookNoteError}
            </p>
          )}
          <button
            type="button"
            data-testid="photo-wheels-save-look-btn"
            disabled={disabled}
            onClick={handleSaveLook}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            className={`flex min-h-[22px] w-full items-center justify-center rounded-[2px] border border-[var(--accent-focus)] bg-[var(--accent-focus)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent-on-solid)] enabled:hover:brightness-110 ${DISABLED_BTN_CLASS}`}
          >
            現在のルックを保存
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <label className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-1.5 h-2.5 w-2.5 -translate-y-1/2 text-[var(--text-muted)]"
              aria-hidden="true"
            />
            <input
              ref={searchInputRef}
              type="text"
              data-testid="photo-wheels-look-search"
              value={lookSearch}
              disabled={disabled}
              aria-invalid={lookSearchError ? "true" : undefined}
              aria-describedby={lookSearchError ? ids.searchErr : undefined}
              onFocus={() => {
                focusedFieldRef.current = "search";
                setFocusedField("search");
              }}
              onBlur={() => {
                if (focusedFieldRef.current === "search") {
                  focusedFieldRef.current = null;
                  setFocusedField(null);
                }
              }}
              onChange={(e) => handleLookSearchChange(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (isImeComposingKeyEvent(e)) return;
                if (e.key === "Delete" || e.key === "Backspace" || e.key === "Enter") {
                  e.stopPropagation();
                  return;
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.repeat) return;
                  revertFocusedField("search");
                }
              }}
              placeholder="名前・メモ検索"
              aria-label="自作ルックを検索"
              className={`h-[22px] w-full rounded-[2px] border bg-[var(--bg-surface)] pl-5 pr-1.5 text-[10px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-focus)] focus:outline-none ${
                lookSearchError
                  ? "border-[var(--btn-danger-border)]"
                  : "border-[var(--border-default)]"
              } ${DISABLED_BTN_CLASS}`}
            />
          </label>
          <button
            type="button"
            data-testid="photo-wheels-favorites-filter-btn"
            aria-pressed={favoritesOnly}
            disabled={disabled}
            onClick={() => setFavoritesOnly((prev) => !prev)}
            onKeyDown={(e) => {
              guardButtonRepeat(e);
            }}
            className={`flex min-h-[22px] items-center gap-1 rounded-[2px] border px-1.5 py-0.5 text-[10px] font-medium transition-colors ${
              favoritesOnly
                ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                : "border-[var(--border-default)] bg-[var(--bg-subbar)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            } ${DISABLED_BTN_CLASS}`}
          >
            <Star className="h-2.5 w-2.5 shrink-0" />
            <span>★のみ</span>
          </button>
        </div>
        {lookSearchError && (
          <p
            id={ids.searchErr}
            role="alert"
            className="m-0 break-words text-[10px] text-[var(--btn-danger-fg)]"
          >
            {lookSearchError}
          </p>
        )}

        {filteredLooks.length === 0 ? (
          <p
            data-testid="photo-wheels-custom-empty"
            className="break-words rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] px-2 py-1.5 text-[10px] text-[var(--text-muted)]"
          >
            {presetStore.looks.length === 0
              ? "自作ルックはまだありません。名前とメモを付けて保存できます。"
              : "条件に一致する自作ルックはありません。"}
          </p>
        ) : (
          <div data-testid="photo-wheels-custom-list" className="space-y-1">
            {(() => {
              const uniqueKey = makeUniqueKeyCounter();
              return filteredLooks.map((look) => (
                <div
                  key={uniqueKey(look.id)}
                  data-testid="photo-wheels-custom-card"
                  className="space-y-1 rounded-[2px] border border-[var(--border-subtle)] bg-[var(--bg-subbar)] p-1.5"
                >
                  <div className="flex min-w-0 items-start gap-1">
                    {look.favorite && (
                      <Star
                        className="mt-[1px] h-2.5 w-2.5 shrink-0 fill-current text-[var(--tone-amber-fg)]"
                        aria-label="お気に入り"
                      />
                    )}
                    <span className="min-w-0 break-words text-[10px] font-semibold text-[var(--text-primary)]">
                      {look.name}
                    </span>
                  </div>
                  {look.note && (
                    <p className="m-0 break-words text-[10px] text-[var(--text-secondary)]">
                      {look.note}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center justify-end gap-1">
                    <button
                      type="button"
                      data-testid="photo-wheels-custom-apply-btn"
                      disabled={disabled}
                      onClick={() => handleApplyLook(look)}
                      onKeyDown={(e) => {
                        guardButtonRepeat(e);
                      }}
                      className={`min-h-[20px] rounded-[2px] border border-[var(--tone-emerald-border)] bg-[var(--tone-emerald-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-emerald-fg)] hover:bg-[var(--tone-emerald-bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      適用
                    </button>
                    <button
                      type="button"
                      data-testid="photo-wheels-custom-fav-btn"
                      aria-pressed={look.favorite}
                      aria-label={`${look.name}をお気に入り切り替え`}
                      disabled={disabled}
                      onClick={() => handleToggleFavorite(look)}
                      onKeyDown={(e) => {
                        guardButtonRepeat(e);
                      }}
                      className={`flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
                        look.favorite
                          ? "border-[var(--tone-amber-border)] bg-[var(--tone-amber-bg)] text-[var(--tone-amber-fg)]"
                          : "border-[var(--border-default)] bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      } ${DISABLED_BTN_CLASS}`}
                    >
                      <Star className={`h-2.5 w-2.5 ${look.favorite ? "fill-current" : ""}`} />
                    </button>
                    <button
                      type="button"
                      data-testid="photo-wheels-custom-delete-btn"
                      aria-label={`${look.name}を削除`}
                      disabled={disabled}
                      onClick={() => handleDeleteLook(look)}
                      onKeyDown={(e) => {
                        guardButtonRepeat(e);
                      }}
                      className={`flex h-[20px] w-[20px] shrink-0 items-center justify-center rounded-[2px] border border-[var(--btn-danger-border)] bg-[var(--btn-danger-bg)] text-[var(--btn-danger-fg)] hover:bg-[var(--btn-danger-bg-hover)] ${DISABLED_BTN_CLASS}`}
                    >
                      <Trash2 className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>
              ));
            })()}
          </div>
        )}
      </div>

      {/* Footer Telemetry / Sync Hint */}
      <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--text-muted)]">
        <span className="min-w-0 break-words">R / G / B ＆ Y 独立補正</span>
        <span className="min-w-0 break-words">
          {studio.clientMode === "tauri" ? "IPC リアルタイム同期" : "ローカルプレビュー"}
        </span>
      </div>
    </div>
  );
}
