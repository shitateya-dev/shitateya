/**
 * Persistent store for custom Photo Color Wheels looks (Lift / Gamma / Gain),
 * cross-project clipboard, and sanitized JSON pack export/import (Issue #781).
 */

import { useSyncExternalStore } from "react";

export const PHOTO_WHEELS_PRESETS_STORAGE_KEY = "shitateya.photo.colorWheelsPresets.v1";
export const PHOTO_WHEELS_PACK_SCHEMA = "shitateya.photoColorWheelsLooks.v1";
export const PHOTO_WHEELS_UNDO_LIMIT = 50;

export type PhotoWheelsDuplicateMode = "skip" | "overwrite" | "rename";

export interface WheelsVector {
  x: number;
  y: number;
  luma: number;
}

export interface WheelsLookParams {
  lift: WheelsVector;
  gamma: WheelsVector;
  gain: WheelsVector;
}

export interface PhotoWheelsCustomLook {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly params: WheelsLookParams;
  readonly updatedAt: string;
}

export interface PhotoWheelsClipboard {
  readonly params: WheelsLookParams;
  readonly copiedAt: string;
}

export interface PhotoWheelsPresetStoreState {
  readonly looks: readonly PhotoWheelsCustomLook[];
  readonly clipboard: PhotoWheelsClipboard | null;
}

export interface PhotoWheelsSaveResult {
  readonly ok: boolean;
  readonly look?: PhotoWheelsCustomLook;
  readonly error?: string;
}

export interface PhotoWheelsExportResult {
  readonly ok: boolean;
  readonly json?: string;
  readonly count?: number;
  readonly error?: string;
}

export interface PhotoWheelsImportResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly adjusted: number;
  readonly message: string;
}

const WHEEL_KEYS = ["lift", "gamma", "gain"] as const;
const COMPONENT_EPS = 0.005;

let lookIdSeq = 0;

function nextLookId(): string {
  lookIdSeq += 1;
  return `pwl_${Date.now().toString(36)}_${lookIdSeq.toString(36)}`;
}

function resolveStorage(): Storage | null {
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

export function stripWheelsControlChars(value: unknown): string {
  if (typeof value !== "string") return "";
  let cleaned = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if ((code >= 0x00 && code <= 0x1f) || code === 0x7f) {
      cleaned += " ";
    } else {
      cleaned += value[i];
    }
  }
  return cleaned.trim();
}

export function normalizeWheelsLookNameKey(name: string): string {
  return stripWheelsControlChars(name).replace(/\s+/g, " ").toLowerCase();
}

function roundTo(value: number, digits = 3): number {
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function cloneWheelsParams(params: WheelsLookParams): WheelsLookParams {
  return {
    lift: { ...params.lift },
    gamma: { ...params.gamma },
    gain: { ...params.gain },
  };
}

export function countWheelsDiffFields(a: WheelsLookParams, b: WheelsLookParams): number {
  let count = 0;
  for (const key of WHEEL_KEYS) {
    if (Math.abs(a[key].x - b[key].x) >= COMPONENT_EPS) count += 1;
    if (Math.abs(a[key].y - b[key].y) >= COMPONENT_EPS) count += 1;
    if (Math.abs(a[key].luma - b[key].luma) >= COMPONENT_EPS) count += 1;
  }
  return count;
}

export function areWheelsParamsEqual(a: WheelsLookParams, b: WheelsLookParams): boolean {
  for (const key of WHEEL_KEYS) {
    if (
      Math.abs(a[key].x - b[key].x) >= 1e-6 ||
      Math.abs(a[key].y - b[key].y) >= 1e-6 ||
      Math.abs(a[key].luma - b[key].luma) >= 1e-6
    ) {
      return false;
    }
  }
  return true;
}

function sanitizeWheelVector(raw: unknown): { vector: WheelsVector; adjusted: boolean } {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  let adjusted = obj === null;
  const num = (key: string): number => {
    const val = obj?.[key];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      adjusted = true;
      return 0;
    }
    return val;
  };
  const rawX = num("x");
  const rawY = num("y");
  const rawLuma = num("luma");
  const radius = Math.hypot(rawX, rawY);
  let x = rawX;
  let y = rawY;
  if (radius > 1) {
    adjusted = true;
    x = rawX / radius;
    y = rawY / radius;
  }
  if (rawLuma < -1 || rawLuma > 1) {
    adjusted = true;
  }
  const luma = Math.max(-1, Math.min(1, rawLuma));
  return {
    vector: { x: roundTo(x), y: roundTo(y), luma: roundTo(luma) },
    adjusted,
  };
}

export function sanitizeWheelsParamsWithAudit(raw: unknown): {
  params: WheelsLookParams;
  adjusted: boolean;
} {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  let adjusted = obj === null;
  const lift = sanitizeWheelVector(obj?.lift);
  const gamma = sanitizeWheelVector(obj?.gamma);
  const gain = sanitizeWheelVector(obj?.gain);
  adjusted = adjusted || lift.adjusted || gamma.adjusted || gain.adjusted;
  return {
    params: { lift: lift.vector, gamma: gamma.vector, gain: gain.vector },
    adjusted,
  };
}

function sortLooks(looks: readonly PhotoWheelsCustomLook[]): PhotoWheelsCustomLook[] {
  return [...looks].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    const diff = a.name.localeCompare(b.name, "ja");
    if (diff !== 0) return diff;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function filterWheelsLooks(
  looks: readonly PhotoWheelsCustomLook[],
  query: string,
  favoritesOnly = false,
): PhotoWheelsCustomLook[] {
  const q = stripWheelsControlChars(query).toLowerCase();
  const filtered = looks.filter((look) => {
    if (favoritesOnly && !look.favorite) return false;
    if (!q) return true;
    return look.name.toLowerCase().includes(q) || look.note.toLowerCase().includes(q);
  });
  return sortLooks(filtered);
}

function makeUniqueName(baseName: string, usedKeys: ReadonlySet<string>): string {
  const cleaned = stripWheelsControlChars(baseName) || "ルック";
  let suffix = 2;
  while (suffix < 1_000) {
    const candidate = `${cleaned} (${suffix})`;
    if (!usedKeys.has(normalizeWheelsLookNameKey(candidate))) {
      return candidate;
    }
    suffix += 1;
  }
  return `${cleaned} (${Date.now().toString(36)})`;
}

function readPersistedLooks(): PhotoWheelsCustomLook[] {
  const storage = resolveStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(PHOTO_WHEELS_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { looks?: unknown; favoriteIds?: unknown };
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.looks)) {
      return [];
    }
    const favoriteIdSet = new Set<string>(
      Array.isArray(parsed.favoriteIds)
        ? parsed.favoriteIds.filter((item): item is string => typeof item === "string")
        : [],
    );
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const restored: PhotoWheelsCustomLook[] = [];
    for (const item of parsed.looks) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Partial<PhotoWheelsCustomLook>;
      const name = stripWheelsControlChars(obj.name).slice(0, 80);
      if (!name) continue;
      const nameKey = normalizeWheelsLookNameKey(name);
      if (seenNames.has(nameKey)) continue;
      const rawId = typeof obj.id === "string" && obj.id.trim().length > 0 ? obj.id.trim() : null;
      const id = rawId && !seenIds.has(rawId) ? rawId : nextLookId();
      seenIds.add(id);
      seenNames.add(nameKey);
      const { params } = sanitizeWheelsParamsWithAudit(obj.params);
      restored.push({
        id,
        name,
        note: stripWheelsControlChars(obj.note).slice(0, 200),
        favorite: Boolean(obj.favorite) || favoriteIdSet.has(id),
        params,
        updatedAt:
          typeof obj.updatedAt === "string" && obj.updatedAt.trim().length > 0
            ? obj.updatedAt
            : new Date().toISOString(),
      });
    }
    return sortLooks(restored);
  } catch {
    return [];
  }
}

function writePersistedLooks(looks: readonly PhotoWheelsCustomLook[]): void {
  const storage = resolveStorage();
  if (!storage) return;
  try {
    const favoriteIds = looks.filter((l) => l.favorite).map((l) => l.id);
    storage.setItem(
      PHOTO_WHEELS_PRESETS_STORAGE_KEY,
      JSON.stringify({ schema: PHOTO_WHEELS_PACK_SCHEMA, looks, favoriteIds }),
    );
  } catch {
    // Ignore quota errors
  }
}

function clearPersistedLooks(): void {
  const storage = resolveStorage();
  if (!storage) return;
  try {
    storage.removeItem(PHOTO_WHEELS_PRESETS_STORAGE_KEY);
  } catch {
    // Ignore removal errors
  }
}

let storeState: PhotoWheelsPresetStoreState = {
  looks: readPersistedLooks(),
  clipboard: null,
};

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitState(
  updater: (prev: PhotoWheelsPresetStoreState) => PhotoWheelsPresetStoreState,
  persist = false,
): void {
  const next = updater(storeState);
  if (next === storeState) return;
  storeState = next;
  if (persist) {
    writePersistedLooks(storeState.looks);
  }
  emitChange();
}

export function getPhotoWheelsPresetStoreState(): PhotoWheelsPresetStoreState {
  return storeState;
}

export function subscribePhotoWheelsPresetStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePhotoWheelsPresetStore(): PhotoWheelsPresetStoreState {
  return useSyncExternalStore(
    subscribePhotoWheelsPresetStore,
    getPhotoWheelsPresetStoreState,
    getPhotoWheelsPresetStoreState,
  );
}

export function exportPhotoWheelsPackJson(
  looks: readonly PhotoWheelsCustomLook[] = storeState.looks,
): PhotoWheelsExportResult {
  if (looks.length === 0) {
    return {
      ok: false,
      error: "書き出す自作ルックがありません。先に現在のホイール設定を保存してください。",
    };
  }
  const payload = {
    schema: PHOTO_WHEELS_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    looks: looks.map((look) => ({
      name: look.name,
      note: look.note,
      favorite: look.favorite,
      params: cloneWheelsParams(look.params),
    })),
  };
  return { ok: true, count: looks.length, json: JSON.stringify(payload, null, 2) };
}

export const photoWheelsPresetActions = {
  saveLook(name: string, note: string, params: WheelsLookParams): PhotoWheelsSaveResult {
    const cleanedName = stripWheelsControlChars(name).slice(0, 80);
    if (!cleanedName) {
      return { ok: false, error: "ルック名を入力してください。" };
    }
    const nameKey = normalizeWheelsLookNameKey(cleanedName);
    if (storeState.looks.some((look) => normalizeWheelsLookNameKey(look.name) === nameKey)) {
      return { ok: false, error: "同じ名前の自作ルックがすでに存在します。" };
    }
    const look: PhotoWheelsCustomLook = {
      id: nextLookId(),
      name: cleanedName,
      note: stripWheelsControlChars(note).slice(0, 200),
      favorite: false,
      params: sanitizeWheelsParamsWithAudit(params).params,
      updatedAt: new Date().toISOString(),
    };
    commitState((prev) => ({ ...prev, looks: sortLooks([...prev.looks, look]) }), true);
    return { ok: true, look };
  },

  toggleFavorite(lookId: string): boolean {
    let nextFav = false;
    commitState((prev) => {
      const idx = prev.looks.findIndex((l) => l.id === lookId);
      if (idx === -1) return prev;
      const next = [...prev.looks];
      nextFav = !next[idx].favorite;
      next[idx] = { ...next[idx], favorite: nextFav };
      return { ...prev, looks: sortLooks(next) };
    }, true);
    return nextFav;
  },

  deleteLook(lookId: string): boolean {
    let deleted = false;
    commitState((prev) => {
      const next = prev.looks.filter((l) => l.id !== lookId);
      if (next.length === prev.looks.length) return prev;
      deleted = true;
      return { ...prev, looks: next };
    }, true);
    return deleted;
  },

  copyParams(params: WheelsLookParams): PhotoWheelsClipboard {
    const clipboard: PhotoWheelsClipboard = {
      params: cloneWheelsParams(params),
      copiedAt: new Date().toISOString(),
    };
    commitState((prev) => ({ ...prev, clipboard }));
    return clipboard;
  },

  clearClipboard(): void {
    commitState((prev) => (prev.clipboard === null ? prev : { ...prev, clipboard: null }));
  },

  importPackJson(
    rawJson: string,
    duplicateMode: PhotoWheelsDuplicateMode,
  ): PhotoWheelsImportResult {
    const fail = (error: string): PhotoWheelsImportResult => ({
      ok: false,
      error,
      added: 0,
      overwritten: 0,
      renamed: 0,
      skipped: 0,
      adjusted: 0,
      message: error,
    });

    if (typeof rawJson !== "string" || !rawJson.trim()) {
      return fail("取り込む共有データを貼り付けてください。");
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return fail("共有データの形式が正しくないため取り込めません（破損JSON）。");
    }
    if (!parsed || typeof parsed !== "object") {
      return fail("共有データの形式が正しくありません。");
    }
    const obj = parsed as { schema?: unknown; looks?: unknown };
    if (obj.schema !== PHOTO_WHEELS_PACK_SCHEMA) {
      return fail("カラーホイールルック共有パックの形式ではありません。");
    }
    if (!Array.isArray(obj.looks) || obj.looks.length === 0) {
      return fail("取り込むルック項目が空です。");
    }

    const nextLooks = [...storeState.looks];
    const usedKeys = new Set<string>(nextLooks.map((l) => normalizeWheelsLookNameKey(l.name)));
    let added = 0;
    let overwritten = 0;
    let renamed = 0;
    let skipped = 0;
    let adjusted = 0;
    const nowIso = new Date().toISOString();

    for (const rawItem of obj.looks) {
      if (!rawItem || typeof rawItem !== "object") {
        skipped += 1;
        continue;
      }
      const item = rawItem as {
        name?: unknown;
        note?: unknown;
        favorite?: unknown;
        params?: unknown;
      };
      const rawName = stripWheelsControlChars(item.name).slice(0, 80);
      if (!rawName) {
        skipped += 1;
        continue;
      }
      const rawNote = stripWheelsControlChars(item.note).slice(0, 200);
      const { params, adjusted: itemAdjusted } = sanitizeWheelsParamsWithAudit(item.params);
      if (itemAdjusted) adjusted += 1;

      const nameKey = normalizeWheelsLookNameKey(rawName);
      const existingIndex = nextLooks.findIndex(
        (l) => normalizeWheelsLookNameKey(l.name) === nameKey,
      );

      if (existingIndex !== -1) {
        if (duplicateMode === "skip") {
          skipped += 1;
        } else if (duplicateMode === "overwrite") {
          nextLooks[existingIndex] = {
            ...nextLooks[existingIndex],
            note: rawNote,
            params,
            updatedAt: nowIso,
          };
          overwritten += 1;
        } else {
          const uniqueName = makeUniqueName(rawName, usedKeys);
          usedKeys.add(normalizeWheelsLookNameKey(uniqueName));
          nextLooks.push({
            id: nextLookId(),
            name: uniqueName,
            note: rawNote,
            favorite: Boolean(item.favorite),
            params,
            updatedAt: nowIso,
          });
          renamed += 1;
        }
        continue;
      }

      usedKeys.add(nameKey);
      nextLooks.push({
        id: nextLookId(),
        name: rawName,
        note: rawNote,
        favorite: Boolean(item.favorite),
        params,
        updatedAt: nowIso,
      });
      added += 1;
    }

    if (added + overwritten + renamed + skipped === 0) {
      return fail("取り込み可能な有効なルックが見つかりませんでした。");
    }

    commitState((prev) => ({ ...prev, looks: sortLooks(nextLooks) }), true);

    const message = `取り込み完了: 追加 ${added}件・上書き ${overwritten}件・別名追加 ${renamed}件・スキップ ${skipped}件・範囲補正 ${adjusted}件`;
    return { ok: true, added, overwritten, renamed, skipped, adjusted, message };
  },

  hydrateFromStorage(): PhotoWheelsPresetStoreState {
    storeState = { ...storeState, looks: readPersistedLooks() };
    emitChange();
    return storeState;
  },

  resetStoreForTests(clearStorage = true): void {
    if (clearStorage) {
      clearPersistedLooks();
    }
    storeState = { looks: [], clipboard: null };
    emitChange();
  },
};
