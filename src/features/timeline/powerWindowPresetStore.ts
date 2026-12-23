/**
 * Persistent store for custom Power Window mask presets, cross-clip clipboard,
 * and sanitized JSON preset-pack export/import (Issue #761).
 */

import { useSyncExternalStore } from "react";
import {
  clonePowerWindowConfig,
  clonePowerWindowParams,
  extractPowerWindowParams,
  POWER_WINDOW_PRESETS,
  type PowerWindowConfig,
  type PowerWindowPresetParams,
  sanitizePowerWindowParamsWithAudit,
} from "./powerWindowEngine";

export const POWER_WINDOW_PRESETS_STORAGE_KEY = "shitateya.timeline.powerWindowPresets.v1";
export const POWER_WINDOW_PACK_SCHEMA = "shitateya.powerWindowPresets.v1";
export const POWER_WINDOW_UNDO_LIMIT = 50;

export type PowerWindowDuplicateMode = "skip" | "overwrite" | "rename";

export interface PowerWindowCustomPreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly params: PowerWindowPresetParams;
  readonly updatedAt: string;
}

export interface PowerWindowClipboard {
  readonly config: PowerWindowConfig;
  readonly copiedAt: string;
}

export interface PowerWindowPresetStoreState {
  readonly presets: readonly PowerWindowCustomPreset[];
  readonly clipboard: PowerWindowClipboard | null;
}

export interface PowerWindowSaveResult {
  readonly ok: boolean;
  readonly preset?: PowerWindowCustomPreset;
  readonly error?: string;
}

export interface PowerWindowExportResult {
  readonly ok: boolean;
  readonly json?: string;
  readonly count?: number;
  readonly error?: string;
}

export interface PowerWindowImportResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly adjusted: number;
  readonly message: string;
}

let presetIdSeq = 0;

function nextPresetId(): string {
  presetIdSeq += 1;
  return `pwp_${Date.now().toString(36)}_${presetIdSeq.toString(36)}`;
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

export function stripPowerWindowControlChars(value: unknown): string {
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

export function normalizePowerWindowPresetNameKey(name: string): string {
  return stripPowerWindowControlChars(name).replace(/\s+/g, " ").toLowerCase();
}

const BUILT_IN_NAME_KEYS: ReadonlySet<string> = new Set(
  POWER_WINDOW_PRESETS.map((preset) => normalizePowerWindowPresetNameKey(preset.label)),
);

function sortPresets(presets: readonly PowerWindowCustomPreset[]): PowerWindowCustomPreset[] {
  return [...presets].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    const diff = a.name.localeCompare(b.name, "ja");
    if (diff !== 0) return diff;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function filterPowerWindowPresets(
  presets: readonly PowerWindowCustomPreset[],
  query: string,
  favoritesOnly = false,
): PowerWindowCustomPreset[] {
  const q = stripPowerWindowControlChars(query).toLowerCase();
  const filtered = presets.filter((preset) => {
    if (favoritesOnly && !preset.favorite) return false;
    if (!q) return true;
    return preset.name.toLowerCase().includes(q) || preset.note.toLowerCase().includes(q);
  });
  return sortPresets(filtered);
}

function makeUniqueName(baseName: string, usedKeys: ReadonlySet<string>): string {
  const cleaned = stripPowerWindowControlChars(baseName) || "部分補正設定";
  let suffix = 2;
  while (suffix < 1_000) {
    const candidate = `${cleaned} (${suffix})`;
    if (!usedKeys.has(normalizePowerWindowPresetNameKey(candidate))) {
      return candidate;
    }
    suffix += 1;
  }
  return `${cleaned} (${Date.now().toString(36)})`;
}

function readPersistedPresets(): PowerWindowCustomPreset[] {
  const storage = resolveStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(POWER_WINDOW_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { presets?: unknown; favoriteIds?: unknown };
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.presets)) {
      return [];
    }
    const favoriteIdSet = new Set<string>(
      Array.isArray(parsed.favoriteIds)
        ? parsed.favoriteIds.filter((item): item is string => typeof item === "string")
        : [],
    );
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const restored: PowerWindowCustomPreset[] = [];
    for (const item of parsed.presets) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Partial<PowerWindowCustomPreset>;
      const name = stripPowerWindowControlChars(obj.name).slice(0, 80);
      if (!name) continue;
      const nameKey = normalizePowerWindowPresetNameKey(name);
      if (BUILT_IN_NAME_KEYS.has(nameKey) || seenNames.has(nameKey)) continue;
      const rawId = typeof obj.id === "string" && obj.id.trim().length > 0 ? obj.id.trim() : null;
      const id = rawId && !seenIds.has(rawId) ? rawId : nextPresetId();
      seenIds.add(id);
      seenNames.add(nameKey);
      const { params } = sanitizePowerWindowParamsWithAudit(obj.params);
      restored.push({
        id,
        name,
        note: stripPowerWindowControlChars(obj.note).slice(0, 200),
        favorite: Boolean(obj.favorite) || favoriteIdSet.has(id),
        params,
        updatedAt:
          typeof obj.updatedAt === "string" && obj.updatedAt.trim().length > 0
            ? obj.updatedAt
            : new Date().toISOString(),
      });
    }
    return sortPresets(restored);
  } catch {
    return [];
  }
}

function writePersistedPresets(presets: readonly PowerWindowCustomPreset[]): void {
  const storage = resolveStorage();
  if (!storage) return;
  try {
    const favoriteIds = presets.filter((p) => p.favorite).map((p) => p.id);
    storage.setItem(
      POWER_WINDOW_PRESETS_STORAGE_KEY,
      JSON.stringify({
        schema: POWER_WINDOW_PACK_SCHEMA,
        presets,
        favoriteIds,
      }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

function clearPersistedPresets(): void {
  const storage = resolveStorage();
  if (!storage) return;
  try {
    storage.removeItem(POWER_WINDOW_PRESETS_STORAGE_KEY);
  } catch {
    // Ignore removal errors
  }
}

let storeState: PowerWindowPresetStoreState = {
  presets: readPersistedPresets(),
  clipboard: null,
};

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitState(
  updater: (prev: PowerWindowPresetStoreState) => PowerWindowPresetStoreState,
  persistPresets = false,
): void {
  const next = updater(storeState);
  if (next === storeState) return;
  storeState = next;
  if (persistPresets) {
    writePersistedPresets(storeState.presets);
  }
  emitChange();
}

export function getPowerWindowPresetStoreState(): PowerWindowPresetStoreState {
  return storeState;
}

export function subscribePowerWindowPresetStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePowerWindowPresetStore(): PowerWindowPresetStoreState {
  return useSyncExternalStore(
    subscribePowerWindowPresetStore,
    getPowerWindowPresetStoreState,
    getPowerWindowPresetStoreState,
  );
}

export function exportPowerWindowPresetPackJson(
  presets: readonly PowerWindowCustomPreset[] = storeState.presets,
): PowerWindowExportResult {
  if (presets.length === 0) {
    return {
      ok: false,
      error: "書き出す自作設定がありません。先に現在のマスク設定を保存してください。",
    };
  }
  const payload = {
    schema: POWER_WINDOW_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    presets: presets.map((preset) => ({
      name: preset.name,
      note: preset.note,
      favorite: preset.favorite,
      params: clonePowerWindowParams(preset.params),
    })),
  };
  return {
    ok: true,
    count: presets.length,
    json: JSON.stringify(payload, null, 2),
  };
}

export const powerWindowPresetActions = {
  savePreset(name: string, note: string, config: PowerWindowConfig): PowerWindowSaveResult {
    const cleanedName = stripPowerWindowControlChars(name).slice(0, 80);
    if (!cleanedName) {
      return { ok: false, error: "設定名を入力してください。" };
    }
    const nameKey = normalizePowerWindowPresetNameKey(cleanedName);
    if (BUILT_IN_NAME_KEYS.has(nameKey)) {
      return {
        ok: false,
        error: "既定の部分補正ひな形と同じ名前は使用できません。",
      };
    }
    if (
      storeState.presets.some(
        (preset) => normalizePowerWindowPresetNameKey(preset.name) === nameKey,
      )
    ) {
      return {
        ok: false,
        error: "同じ名前の自作設定がすでに存在します。",
      };
    }
    const preset: PowerWindowCustomPreset = {
      id: nextPresetId(),
      name: cleanedName,
      note: stripPowerWindowControlChars(note).slice(0, 200),
      favorite: false,
      params: extractPowerWindowParams(config),
      updatedAt: new Date().toISOString(),
    };
    commitState(
      (prev) => ({
        ...prev,
        presets: sortPresets([...prev.presets, preset]),
      }),
      true,
    );
    return { ok: true, preset };
  },

  toggleFavorite(presetId: string): boolean {
    let nextFav = false;
    commitState((prev) => {
      const idx = prev.presets.findIndex((p) => p.id === presetId);
      if (idx === -1) return prev;
      const nextPresets = [...prev.presets];
      nextFav = !nextPresets[idx].favorite;
      nextPresets[idx] = { ...nextPresets[idx], favorite: nextFav };
      return {
        ...prev,
        presets: sortPresets(nextPresets),
      };
    }, true);
    return nextFav;
  },

  deletePreset(presetId: string): boolean {
    let deleted = false;
    commitState((prev) => {
      const nextPresets = prev.presets.filter((p) => p.id !== presetId);
      if (nextPresets.length === prev.presets.length) return prev;
      deleted = true;
      return {
        ...prev,
        presets: nextPresets,
      };
    }, true);
    return deleted;
  },

  copyConfig(config: PowerWindowConfig): PowerWindowClipboard {
    const clipboard: PowerWindowClipboard = {
      config: clonePowerWindowConfig(config),
      copiedAt: new Date().toISOString(),
    };
    commitState((prev) => ({
      ...prev,
      clipboard,
    }));
    return clipboard;
  },

  clearClipboard(): void {
    commitState((prev) => (prev.clipboard === null ? prev : { ...prev, clipboard: null }));
  },

  importPresetPackJson(
    rawJson: string,
    duplicateMode: PowerWindowDuplicateMode,
  ): PowerWindowImportResult {
    const fail = (error: string): PowerWindowImportResult => ({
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
    const obj = parsed as { schema?: unknown; presets?: unknown };
    if (obj.schema !== POWER_WINDOW_PACK_SCHEMA) {
      return fail("部分色補正ウィンドウ共有パックの形式ではありません。");
    }
    if (!Array.isArray(obj.presets) || obj.presets.length === 0) {
      return fail("取り込む設定項目が空です。");
    }

    const nextPresets = [...storeState.presets];
    const usedKeys = new Set<string>([
      ...BUILT_IN_NAME_KEYS,
      ...nextPresets.map((p) => normalizePowerWindowPresetNameKey(p.name)),
    ]);

    let added = 0;
    let overwritten = 0;
    let renamed = 0;
    let skipped = 0;
    let adjusted = 0;
    const nowIso = new Date().toISOString();

    for (const rawItem of obj.presets) {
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
      const rawName = stripPowerWindowControlChars(item.name).slice(0, 80);
      if (!rawName) {
        skipped += 1;
        continue;
      }
      const rawNote = stripPowerWindowControlChars(item.note).slice(0, 200);
      const { params, adjusted: itemAdjusted } = sanitizePowerWindowParamsWithAudit(item.params);
      if (itemAdjusted) adjusted += 1;

      const nameKey = normalizePowerWindowPresetNameKey(rawName);
      const hitsBuiltIn = BUILT_IN_NAME_KEYS.has(nameKey);
      const existingIndex = nextPresets.findIndex(
        (p) => normalizePowerWindowPresetNameKey(p.name) === nameKey,
      );

      if (hitsBuiltIn) {
        if (duplicateMode === "skip") {
          skipped += 1;
          continue;
        }
        const uniqueName = makeUniqueName(rawName, usedKeys);
        usedKeys.add(normalizePowerWindowPresetNameKey(uniqueName));
        nextPresets.push({
          id: nextPresetId(),
          name: uniqueName,
          note: rawNote,
          favorite: Boolean(item.favorite),
          params,
          updatedAt: nowIso,
        });
        renamed += 1;
        continue;
      }

      if (existingIndex !== -1) {
        if (duplicateMode === "skip") {
          skipped += 1;
        } else if (duplicateMode === "overwrite") {
          const existing = nextPresets[existingIndex];
          nextPresets[existingIndex] = {
            ...existing,
            note: rawNote,
            params,
            updatedAt: nowIso,
          };
          overwritten += 1;
        } else {
          const uniqueName = makeUniqueName(rawName, usedKeys);
          usedKeys.add(normalizePowerWindowPresetNameKey(uniqueName));
          nextPresets.push({
            id: nextPresetId(),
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
      nextPresets.push({
        id: nextPresetId(),
        name: rawName,
        note: rawNote,
        favorite: Boolean(item.favorite),
        params,
        updatedAt: nowIso,
      });
      added += 1;
    }

    if (added + overwritten + renamed + skipped === 0) {
      return fail("取り込み可能な有効な設定が見つかりませんでした。");
    }

    commitState(
      (prev) => ({
        ...prev,
        presets: sortPresets(nextPresets),
      }),
      true,
    );

    const message = `取り込み完了: 追加 ${added}件・上書き ${overwritten}件・別名追加 ${renamed}件・スキップ ${skipped}件・範囲補正 ${adjusted}件`;
    return {
      ok: true,
      added,
      overwritten,
      renamed,
      skipped,
      adjusted,
      message,
    };
  },

  hydrateFromStorage(): PowerWindowPresetStoreState {
    storeState = {
      ...storeState,
      presets: readPersistedPresets(),
    };
    emitChange();
    return storeState;
  },

  resetStoreForTests(clearStorage = true): void {
    if (clearStorage) {
      clearPersistedPresets();
    }
    storeState = {
      presets: [],
      clipboard: null,
    };
    emitChange();
  },
};
