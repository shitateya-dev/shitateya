import { useSyncExternalStore } from "react";
import { KEYFRAME_PROPERTIES } from "../../app/studioTypes";
import type { EasingKindDto, KeyframePropertyDto, KeyframeSpecDto } from "../../generated/bindings";
import {
  clampBezierHandles,
  clampKeyframePropertyValue,
  clampKeyframeTimeMs,
  easingKindToBezierHandles,
  getKeyframePropertyMeta,
  isCubicBezierEasing,
  isHoldEasing,
  type KeyframeBezierHandles,
} from "./keyframeCurveMath";

export const KEYFRAME_MOTION_PRESETS_STORAGE_KEY = "shitateya.timeline.keyframeMotionPresets.v1";
export const KEYFRAME_MOTION_PACK_SCHEMA = "shitateya.keyframe-motion-presets";
export const KEYFRAME_MOTION_PACK_VERSION = 1;
export const MAX_MOTION_PRESETS = 100;
export const MAX_MOTION_NAME_LEN = 48;
export const MAX_MOTION_NOTE_LEN = 120;
export const MAX_MOTION_UNDO_HISTORY = 50;

export type MotionConflictPolicy = "skip" | "overwrite" | "rename";

export interface KeyframeMotionItem {
  readonly property: KeyframePropertyDto;
  readonly timeRatio: number;
  readonly value: number;
  readonly easing: EasingKindDto;
  readonly handles?: KeyframeBezierHandles;
}

export interface KeyframeMotionPreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly items: readonly KeyframeMotionItem[];
  readonly createdAt: number;
}

export interface KeyframeMotionPresetState {
  readonly presets: readonly KeyframeMotionPreset[];
  readonly favoriteIds: readonly string[];
}

export interface KeyframeMotionClipboard {
  readonly items: readonly KeyframeMotionItem[];
  readonly propertyCount: number;
  readonly copiedAt: number;
}

export interface KeyframeMotionSnapshot {
  readonly keyframes: KeyframeSpecDto[];
  readonly handlesById: Record<string, KeyframeBezierHandles>;
}

export type MotionPresetMutationResult =
  | { readonly ok: true; readonly preset: KeyframeMotionPreset; readonly message: string }
  | { readonly ok: false; readonly message: string };

export type MotionPackExportResult =
  | { readonly ok: true; readonly json: string; readonly count: number; readonly message: string }
  | { readonly ok: false; readonly message: string };

export interface MotionPackImportResult {
  readonly ok: boolean;
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly clamped: number;
  readonly invalid: number;
  readonly message: string;
}

const VALID_PROPERTIES = new Set<string>(KEYFRAME_PROPERTIES.map((item) => item.id));
const VALID_SIMPLE_EASINGS = new Set<string>([
  "linear",
  "ease_in",
  "ease_out",
  "ease_in_out",
  "hold",
]);

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code < 32 || code === 127 ? " " : raw[i];
  }
  return out;
}

function sanitizeName(raw: string): string {
  return stripControlChars(raw).replace(/\s+/g, " ").trim().slice(0, MAX_MOTION_NAME_LEN);
}

function sanitizeNote(raw: string): string {
  return stripControlChars(raw).trim().slice(0, MAX_MOTION_NOTE_LEN);
}

function normalizeKey(name: string): string {
  return name.trim().toLowerCase();
}

function clampRatio(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(Math.max(0, Math.min(1, value)).toFixed(4));
}

function cloneEasing(easing: EasingKindDto): EasingKindDto {
  if (isCubicBezierEasing(easing)) {
    const cb = easing.cubic_bezier;
    return {
      cubic_bezier: {
        x1: cb.x1,
        y1: cb.y1,
        x2: cb.x2,
        y2: cb.y2,
      },
    };
  }
  return easing;
}

function cloneHandles(
  handles: KeyframeBezierHandles | null | undefined,
): KeyframeBezierHandles | undefined {
  if (!handles) return undefined;
  return clampBezierHandles(handles, 3);
}

function isValidProperty(value: unknown): value is KeyframePropertyDto {
  return typeof value === "string" && VALID_PROPERTIES.has(value);
}

function sanitizeEasing(raw: unknown): { easing: EasingKindDto; clamped: boolean } {
  if (typeof raw === "string" && VALID_SIMPLE_EASINGS.has(raw)) {
    return { easing: raw as EasingKindDto, clamped: false };
  }
  if (typeof raw === "object" && raw !== null && "cubic_bezier" in raw) {
    const candidate = (raw as { cubic_bezier: unknown }).cubic_bezier;
    if (typeof candidate === "object" && candidate !== null) {
      const cb = candidate as Record<string, unknown>;
      const rawHandles: number[] = [
        typeof cb.x1 === "number" ? cb.x1 : 0,
        typeof cb.y1 === "number" ? cb.y1 : 0,
        typeof cb.x2 === "number" ? cb.x2 : 1,
        typeof cb.y2 === "number" ? cb.y2 : 1,
      ];
      const allFinite = rawHandles.every((n) => Number.isFinite(n));
      const clampedHandles = clampBezierHandles(
        [rawHandles[0], rawHandles[1], rawHandles[2], rawHandles[3]],
        3,
      );
      const changed =
        !allFinite ||
        Math.abs(clampedHandles[0] - rawHandles[0]) > 1e-4 ||
        Math.abs(clampedHandles[1] - rawHandles[1]) > 1e-4 ||
        Math.abs(clampedHandles[2] - rawHandles[2]) > 1e-4 ||
        Math.abs(clampedHandles[3] - rawHandles[3]) > 1e-4;
      return {
        easing: {
          cubic_bezier: {
            x1: clampedHandles[0],
            y1: clampedHandles[1],
            x2: clampedHandles[2],
            y2: clampedHandles[3],
          },
        },
        clamped: changed,
      };
    }
  }
  return { easing: "linear", clamped: true };
}

function sanitizeMotionItem(raw: unknown): {
  item: KeyframeMotionItem | null;
  clampedCount: number;
} {
  if (typeof raw !== "object" || raw === null) {
    return { item: null, clampedCount: 0 };
  }
  const obj = raw as Record<string, unknown>;
  if (!isValidProperty(obj.property)) {
    return { item: null, clampedCount: 0 };
  }
  if (typeof obj.timeRatio !== "number" || !Number.isFinite(obj.timeRatio)) {
    return { item: null, clampedCount: 0 };
  }
  if (typeof obj.value !== "number" || !Number.isFinite(obj.value)) {
    return { item: null, clampedCount: 0 };
  }

  let clampedCount = 0;
  const clampedRatio = clampRatio(obj.timeRatio);
  if (Math.abs(clampedRatio - obj.timeRatio) > 1e-4) {
    clampedCount += 1;
  }

  const clampedValue = clampKeyframePropertyValue(obj.property, obj.value);
  if (Math.abs(clampedValue - obj.value) > 1e-4) {
    clampedCount += 1;
  }

  const easingRes = sanitizeEasing(obj.easing);
  if (easingRes.clamped) {
    clampedCount += 1;
  }

  let handles: KeyframeBezierHandles | undefined;
  if (!isHoldEasing(easingRes.easing) && obj.handles !== undefined) {
    if (
      Array.isArray(obj.handles) &&
      obj.handles.length === 4 &&
      obj.handles.every((n) => typeof n === "number" && Number.isFinite(n))
    ) {
      const rawH = obj.handles as [number, number, number, number];
      const nextH = clampBezierHandles(rawH, 3);
      if (
        Math.abs(nextH[0] - rawH[0]) > 1e-4 ||
        Math.abs(nextH[1] - rawH[1]) > 1e-4 ||
        Math.abs(nextH[2] - rawH[2]) > 1e-4 ||
        Math.abs(nextH[3] - rawH[3]) > 1e-4
      ) {
        clampedCount += 1;
      }
      handles = nextH;
    } else {
      clampedCount += 1;
    }
  }

  return {
    item: handles
      ? {
          property: obj.property,
          timeRatio: clampedRatio,
          value: clampedValue,
          easing: easingRes.easing,
          handles,
        }
      : {
          property: obj.property,
          timeRatio: clampedRatio,
          value: clampedValue,
          easing: easingRes.easing,
        },
    clampedCount,
  };
}

function sortMotionItems(items: readonly KeyframeMotionItem[]): KeyframeMotionItem[] {
  return items
    .slice()
    .sort((a, b) => a.timeRatio - b.timeRatio || a.property.localeCompare(b.property));
}

export function captureMotionItems(
  keyframes: readonly KeyframeSpecDto[],
  durationMs: number,
  customHandlesById?: Readonly<Record<string, KeyframeBezierHandles>>,
): KeyframeMotionItem[] {
  const safeDuration = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 0;
  const captured: KeyframeMotionItem[] = keyframes.map((kf) => {
    const meta = getKeyframePropertyMeta(kf.property);
    const rawRatio = safeDuration > 0 && Number.isFinite(kf.timeMs) ? kf.timeMs / safeDuration : 0;
    const timeRatio = clampRatio(rawRatio);
    const value = clampKeyframePropertyValue(kf.property, kf.value ?? meta.defaultValue);
    const easing = cloneEasing(kf.easing);
    const handles = isHoldEasing(easing)
      ? undefined
      : cloneHandles(
          customHandlesById?.[kf.id] ??
            (isCubicBezierEasing(easing) ? easingKindToBezierHandles(easing) : undefined),
        );
    return handles
      ? { property: kf.property, timeRatio, value, easing, handles }
      : { property: kf.property, timeRatio, value, easing };
  });
  return sortMotionItems(captured);
}

let materializeSeq = 0;

export function materializeMotionItems(
  items: readonly KeyframeMotionItem[],
  targetDurationMs: number,
): {
  keyframes: KeyframeSpecDto[];
  handlesById: Record<string, KeyframeBezierHandles | null>;
  mergedCount: number;
} {
  const safeDuration =
    Number.isFinite(targetDurationMs) && targetDurationMs > 0 ? Math.round(targetDurationMs) : 0;
  const deduped = new Map<string, { kf: KeyframeSpecDto; handles: KeyframeBezierHandles | null }>();
  let mergedCount = 0;

  for (const item of items) {
    const timeMs = clampKeyframeTimeMs(clampRatio(item.timeRatio) * safeDuration, safeDuration);
    const value = clampKeyframePropertyValue(item.property, item.value);
    const easing = cloneEasing(item.easing);
    const slotKey = `${item.property}::${timeMs}`;
    if (deduped.has(slotKey)) {
      mergedCount += 1;
    }
    materializeSeq += 1;
    const id = `kf_${item.property}_${timeMs}_${Date.now().toString(36).slice(-3)}${materializeSeq.toString(36)}`;
    const handles = isHoldEasing(easing)
      ? null
      : (cloneHandles(
          item.handles ??
            (isCubicBezierEasing(easing) ? easingKindToBezierHandles(easing) : undefined),
        ) ?? null);
    deduped.set(slotKey, {
      kf: {
        id,
        property: item.property,
        timeMs,
        value,
        easing,
      },
      handles,
    });
  }

  const keyframes: KeyframeSpecDto[] = [];
  const handlesById: Record<string, KeyframeBezierHandles | null> = {};
  for (const entry of deduped.values()) {
    keyframes.push(entry.kf);
    handlesById[entry.kf.id] = entry.handles;
  }
  keyframes.sort((a, b) => a.timeMs - b.timeMs || a.property.localeCompare(b.property));
  return { keyframes, handlesById, mergedCount };
}

export function cloneKeyframeSnapshot(
  keyframes: readonly KeyframeSpecDto[],
  customHandlesById?: Readonly<Record<string, KeyframeBezierHandles>>,
): KeyframeMotionSnapshot {
  const clonedKeyframes: KeyframeSpecDto[] = keyframes.map((kf) => ({
    id: kf.id,
    property: kf.property,
    timeMs: kf.timeMs,
    value: kf.value,
    easing: cloneEasing(kf.easing),
  }));
  const handlesById: Record<string, KeyframeBezierHandles> = {};
  for (const kf of keyframes) {
    const h = customHandlesById?.[kf.id];
    if (h) {
      handlesById[kf.id] = clampBezierHandles(h, 3);
    }
  }
  return { keyframes: clonedKeyframes, handlesById };
}

export function computeKeyframesSignature(keyframes: readonly KeyframeSpecDto[]): string {
  return keyframes
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id) || a.timeMs - b.timeMs)
    .map((kf) => {
      const easingSig = isCubicBezierEasing(kf.easing)
        ? `cb:${kf.easing.cubic_bezier.x1 ?? 0},${kf.easing.cubic_bezier.y1 ?? 0},${kf.easing.cubic_bezier.x2 ?? 1},${kf.easing.cubic_bezier.y2 ?? 1}`
        : String(kf.easing);
      return `${kf.id}|${kf.property}|${kf.timeMs}|${kf.value ?? ""}|${easingSig}`;
    })
    .join(";");
}

function countUniqueProperties(items: readonly KeyframeMotionItem[]): number {
  return new Set(items.map((item) => item.property)).size;
}

export function summarizeMotionProperties(items: readonly KeyframeMotionItem[]): string {
  const labels: string[] = [];
  const seen = new Set<KeyframePropertyDto>();
  for (const item of items) {
    if (seen.has(item.property)) continue;
    seen.add(item.property);
    labels.push(getKeyframePropertyMeta(item.property).label);
  }
  return labels.join("・");
}

function emptyState(): KeyframeMotionPresetState {
  return { presets: [], favoriteIds: [] };
}

let presetSeq = 0;

function generatePresetId(): string {
  presetSeq += 1;
  return `kmp-${Date.now().toString(36)}-${presetSeq.toString(36)}`;
}

function sanitizeStoredPreset(raw: unknown): KeyframeMotionPreset | null {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || obj.id.trim().length === 0) return null;
  if (typeof obj.name !== "string") return null;
  const name = sanitizeName(obj.name);
  if (name.length === 0) return null;
  const note = typeof obj.note === "string" ? sanitizeNote(obj.note) : "";
  if (!Array.isArray(obj.items) || obj.items.length === 0) return null;

  const items: KeyframeMotionItem[] = [];
  for (const rawItem of obj.items) {
    const res = sanitizeMotionItem(rawItem);
    if (res.item) items.push(res.item);
  }
  if (items.length === 0) return null;

  const createdAt =
    typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt) ? obj.createdAt : 0;
  return {
    id: obj.id,
    name,
    note,
    items: sortMotionItems(items),
    createdAt,
  };
}

function loadStateFromStorage(): KeyframeMotionPresetState {
  if (typeof localStorage === "undefined") return emptyState();
  try {
    const raw = localStorage.getItem(KEYFRAME_MOTION_PRESETS_STORAGE_KEY);
    if (!raw) return emptyState();
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return emptyState();
    const obj = parsed as Record<string, unknown>;
    const rawPresets = Array.isArray(obj.presets) ? obj.presets : [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const presets: KeyframeMotionPreset[] = [];
    for (const candidate of rawPresets) {
      if (presets.length >= MAX_MOTION_PRESETS) break;
      const sanitized = sanitizeStoredPreset(candidate);
      if (!sanitized) continue;
      const key = normalizeKey(sanitized.name);
      if (seenIds.has(sanitized.id) || seenNames.has(key)) continue;
      seenIds.add(sanitized.id);
      seenNames.add(key);
      presets.push(sanitized);
    }
    const rawFavs = Array.isArray(obj.favoriteIds) ? obj.favoriteIds : [];
    const favoriteIds: string[] = [];
    const seenFavs = new Set<string>();
    for (const favId of rawFavs) {
      if (typeof favId === "string" && seenIds.has(favId) && !seenFavs.has(favId)) {
        seenFavs.add(favId);
        favoriteIds.push(favId);
      }
    }
    return { presets, favoriteIds };
  } catch {
    return emptyState();
  }
}

function persistState(state: KeyframeMotionPresetState): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(KEYFRAME_MOTION_PRESETS_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota / security errors in restricted environments
  }
}

let storeState: KeyframeMotionPresetState = loadStateFromStorage();
let motionClipboard: KeyframeMotionClipboard | null = null;
const storeListeners = new Set<() => void>();
const clipboardListeners = new Set<() => void>();

function emitStoreChange(): void {
  for (const listener of storeListeners) {
    listener();
  }
}

function emitClipboardChange(): void {
  for (const listener of clipboardListeners) {
    listener();
  }
}

function buildUniqueRename(baseName: string, existingKeys: ReadonlySet<string>): string {
  for (let i = 2; i < 1000; i += 1) {
    const suffix = ` (${i})`;
    const candidate = `${baseName.slice(0, Math.max(1, MAX_MOTION_NAME_LEN - suffix.length))}${suffix}`;
    if (!existingKeys.has(normalizeKey(candidate))) {
      return candidate;
    }
  }
  return `${baseName.slice(0, MAX_MOTION_NAME_LEN - 4)} (x)`;
}

export function listFilteredMotionPresets(
  state: KeyframeMotionPresetState,
  query: string,
  favoritesOnly: boolean,
): KeyframeMotionPreset[] {
  const favSet = new Set(state.favoriteIds);
  const q = query.trim().toLowerCase();
  return state.presets
    .filter((preset) => {
      if (favoritesOnly && !favSet.has(preset.id)) return false;
      if (q.length === 0) return true;
      const propText = summarizeMotionProperties(preset.items).toLowerCase();
      return (
        preset.name.toLowerCase().includes(q) ||
        preset.note.toLowerCase().includes(q) ||
        propText.includes(q)
      );
    })
    .sort((a, b) => {
      const aFav = favSet.has(a.id) ? 0 : 1;
      const bFav = favSet.has(b.id) ? 0 : 1;
      if (aFav !== bFav) return aFav - bFav;
      return b.createdAt - a.createdAt;
    });
}

export const keyframeMotionPresetActions = {
  getState(): KeyframeMotionPresetState {
    return storeState;
  },

  savePreset(
    rawName: string,
    rawNote: string,
    keyframes: readonly KeyframeSpecDto[],
    durationMs: number,
    customHandlesById?: Readonly<Record<string, KeyframeBezierHandles>>,
  ): MotionPresetMutationResult {
    const name = sanitizeName(rawName);
    if (name.length === 0) {
      return { ok: false, message: "モーション名を入力してください。" };
    }
    if (keyframes.length === 0) {
      return { ok: false, message: "保存するキーフレームがありません。" };
    }
    if (storeState.presets.length >= MAX_MOTION_PRESETS) {
      return {
        ok: false,
        message: `自作モーションは最大 ${MAX_MOTION_PRESETS} 件まで保存できます。`,
      };
    }
    const key = normalizeKey(name);
    if (storeState.presets.some((item) => normalizeKey(item.name) === key)) {
      return {
        ok: false,
        message: `「${name}」は既に登録されています。別の名前を指定してください。`,
      };
    }
    const items = captureMotionItems(keyframes, durationMs, customHandlesById);
    const preset: KeyframeMotionPreset = {
      id: generatePresetId(),
      name,
      note: sanitizeNote(rawNote),
      items,
      createdAt: Date.now(),
    };
    storeState = {
      presets: [preset, ...storeState.presets],
      favoriteIds: storeState.favoriteIds,
    };
    persistState(storeState);
    emitStoreChange();
    return {
      ok: true,
      preset,
      message: `モーション「${preset.name}」（${countUniqueProperties(items)}項目・${items.length}点）を保存しました。`,
    };
  },

  toggleFavorite(presetId: string): boolean {
    if (!storeState.presets.some((item) => item.id === presetId)) return false;
    const isFav = storeState.favoriteIds.includes(presetId);
    const favoriteIds = isFav
      ? storeState.favoriteIds.filter((id) => id !== presetId)
      : [...storeState.favoriteIds, presetId];
    storeState = {
      presets: storeState.presets,
      favoriteIds,
    };
    persistState(storeState);
    emitStoreChange();
    return !isFav;
  },

  deletePreset(presetId: string): MotionPresetMutationResult {
    const target = storeState.presets.find((item) => item.id === presetId);
    if (!target) {
      return { ok: false, message: "指定されたモーションが見つかりません。" };
    }
    storeState = {
      presets: storeState.presets.filter((item) => item.id !== presetId),
      favoriteIds: storeState.favoriteIds.filter((id) => id !== presetId),
    };
    persistState(storeState);
    emitStoreChange();
    return {
      ok: true,
      preset: target,
      message: `モーション「${target.name}」を削除しました。`,
    };
  },

  copyToClipboard(
    keyframes: readonly KeyframeSpecDto[],
    durationMs: number,
    customHandlesById?: Readonly<Record<string, KeyframeBezierHandles>>,
  ):
    | { ok: true; count: number; propertyCount: number; message: string }
    | { ok: false; message: string } {
    if (keyframes.length === 0) {
      return { ok: false, message: "コピーするキーフレームがありません。" };
    }
    const items = captureMotionItems(keyframes, durationMs, customHandlesById);
    const propertyCount = countUniqueProperties(items);
    motionClipboard = {
      items,
      propertyCount,
      copiedAt: Date.now(),
    };
    emitClipboardChange();
    return {
      ok: true,
      count: items.length,
      propertyCount,
      message: `全項目モーション（${propertyCount}項目・${items.length}点）をコピーしました。`,
    };
  },

  getClipboard(): KeyframeMotionClipboard | null {
    return motionClipboard;
  },

  clearClipboard(): void {
    motionClipboard = null;
    emitClipboardChange();
  },

  exportJson(): MotionPackExportResult {
    if (storeState.presets.length === 0) {
      return { ok: false, message: "書き出す自作モーションがありません。" };
    }
    const favSet = new Set(storeState.favoriteIds);
    const payload = {
      schema: KEYFRAME_MOTION_PACK_SCHEMA,
      version: KEYFRAME_MOTION_PACK_VERSION,
      presets: storeState.presets.map((preset) => ({
        name: preset.name,
        note: preset.note,
        favorite: favSet.has(preset.id),
        items: preset.items.map((item) => {
          const base: Record<string, unknown> = {
            property: item.property,
            timeRatio: item.timeRatio,
            value: item.value,
            easing: cloneEasing(item.easing),
          };
          if (item.handles) {
            base.handles = [item.handles[0], item.handles[1], item.handles[2], item.handles[3]];
          }
          return base;
        }),
      })),
    };
    return {
      ok: true,
      json: JSON.stringify(payload, null, 2),
      count: storeState.presets.length,
      message: `自作モーション ${storeState.presets.length} 件を書き出しました。`,
    };
  },

  importJson(rawText: string, policy: MotionConflictPolicy = "skip"): MotionPackImportResult {
    const trimmed = rawText.trim();
    if (trimmed.length === 0) {
      return {
        ok: false,
        added: 0,
        overwritten: 0,
        skipped: 0,
        clamped: 0,
        invalid: 0,
        message: "取り込む共有データを入力してください。",
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return {
        ok: false,
        added: 0,
        overwritten: 0,
        skipped: 0,
        clamped: 0,
        invalid: 1,
        message: "共有データの形式を読み取れませんでした。",
      };
    }

    if (typeof parsed !== "object" || parsed === null) {
      return {
        ok: false,
        added: 0,
        overwritten: 0,
        skipped: 0,
        clamped: 0,
        invalid: 1,
        message: "共有データの構造が正しくありません。",
      };
    }

    const root = parsed as Record<string, unknown>;
    if (root.schema !== undefined && root.schema !== KEYFRAME_MOTION_PACK_SCHEMA) {
      return {
        ok: false,
        added: 0,
        overwritten: 0,
        skipped: 0,
        clamped: 0,
        invalid: 1,
        message: "この形式の共有データには対応していません。",
      };
    }

    if (!Array.isArray(root.presets)) {
      return {
        ok: false,
        added: 0,
        overwritten: 0,
        skipped: 0,
        clamped: 0,
        invalid: 1,
        message: "モーション一覧が見つかりませんでした。",
      };
    }

    let nextPresets = storeState.presets.slice();
    const nextFavIds = storeState.favoriteIds.slice();
    const favSet = new Set(nextFavIds);
    const existingKeys = new Set(nextPresets.map((p) => normalizeKey(p.name)));

    let added = 0;
    let overwritten = 0;
    let skipped = 0;
    let clamped = 0;
    let invalid = 0;
    const now = Date.now();

    for (const rawEntry of root.presets) {
      if (typeof rawEntry !== "object" || rawEntry === null) {
        invalid += 1;
        continue;
      }
      const entry = rawEntry as Record<string, unknown>;
      if (typeof entry.name !== "string") {
        invalid += 1;
        continue;
      }
      const name = sanitizeName(entry.name);
      if (name.length === 0) {
        invalid += 1;
        continue;
      }

      const key = normalizeKey(name);
      const existingIdx = nextPresets.findIndex((p) => normalizeKey(p.name) === key);
      if (existingIdx >= 0 && policy === "skip") {
        skipped += 1;
        continue;
      }

      if (!Array.isArray(entry.items) || entry.items.length === 0) {
        invalid += 1;
        continue;
      }

      const items: KeyframeMotionItem[] = [];
      let entryClamped = 0;
      for (const rawItem of entry.items) {
        const res = sanitizeMotionItem(rawItem);
        if (res.item) {
          items.push(res.item);
          entryClamped += res.clampedCount;
        } else {
          entryClamped += 1;
        }
      }

      if (items.length === 0) {
        invalid += 1;
        continue;
      }

      const note = typeof entry.note === "string" ? sanitizeNote(entry.note) : "";
      const sortedItems = sortMotionItems(items);
      clamped += entryClamped;

      if (existingIdx >= 0 && policy === "overwrite") {
        const current = nextPresets[existingIdx];
        nextPresets[existingIdx] = {
          id: current.id,
          name: current.name,
          note,
          items: sortedItems,
          createdAt: current.createdAt,
        };
        overwritten += 1;
        continue;
      }

      if (nextPresets.length >= MAX_MOTION_PRESETS) {
        skipped += 1;
        continue;
      }

      const finalName =
        existingIdx >= 0 && policy === "rename" ? buildUniqueRename(name, existingKeys) : name;
      existingKeys.add(normalizeKey(finalName));
      const newPreset: KeyframeMotionPreset = {
        id: generatePresetId(),
        name: finalName,
        note,
        items: sortedItems,
        createdAt: now + added,
      };
      nextPresets = [newPreset, ...nextPresets];
      if (entry.favorite === true && !favSet.has(newPreset.id)) {
        favSet.add(newPreset.id);
        nextFavIds.push(newPreset.id);
      }
      added += 1;
    }

    if (added > 0 || overwritten > 0) {
      storeState = {
        presets: nextPresets,
        favoriteIds: nextFavIds,
      };
      persistState(storeState);
      emitStoreChange();
    }

    return {
      ok: true,
      added,
      overwritten,
      skipped,
      clamped,
      invalid,
      message: `取り込み完了: 追加 ${added}件・上書き ${overwritten}件・スキップ ${skipped}件・補正 ${clamped}件・無効 ${invalid}件`,
    };
  },

  reloadFromStorageForTesting(): void {
    storeState = loadStateFromStorage();
    emitStoreChange();
  },

  resetForTesting(): void {
    storeState = emptyState();
    motionClipboard = null;
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.removeItem(KEYFRAME_MOTION_PRESETS_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
    }
    emitStoreChange();
    emitClipboardChange();
  },
};

export function useKeyframeMotionPresetState(): KeyframeMotionPresetState {
  return useSyncExternalStore(
    (listener) => {
      storeListeners.add(listener);
      return () => {
        storeListeners.delete(listener);
      };
    },
    () => storeState,
    () => storeState,
  );
}

export function useKeyframeMotionClipboard(): KeyframeMotionClipboard | null {
  return useSyncExternalStore(
    (listener) => {
      clipboardListeners.add(listener);
      return () => {
        clipboardListeners.delete(listener);
      };
    },
    () => motionClipboard,
    () => motionClipboard,
  );
}
