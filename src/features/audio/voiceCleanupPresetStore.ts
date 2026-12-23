/**
 * Store for custom Voice Cleanup presets, cross-track clipboard,
 * 2-slot A/B snapshot comparison, track-scoped Undo/Redo history,
 * and sanitized JSON preset-pack export/import (Issue #728).
 */

import { useSyncExternalStore } from "react";
import {
  areVoiceCleanupSpecsEqual,
  cloneVoiceCleanupParams,
  extractVoiceCleanupParams,
  sanitizeVoiceCleanupParamsWithAudit,
  VOICE_CLEANUP_PRESETS,
  type VoiceCleanupParams,
  type VoiceCleanupPreset,
  type VoiceCleanupSpec,
} from "./voiceCleanupEngine";
import {
  makeVoiceCleanupStorageKey,
  resolveVoiceCleanupStorage,
  type VoiceCleanupTrackState,
} from "./voiceCleanupStore";

export const VOICE_CLEANUP_PRESETS_STORAGE_KEY = "shitateya.fairlight.voiceCleanupPresets.v1";
export const VOICE_CLEANUP_PACK_SCHEMA = "shitateya.voiceCleanupPresets.v1";
export const VOICE_CLEANUP_UNDO_LIMIT = 50;

export type VoiceCleanupDuplicateMode = "skip" | "overwrite" | "rename";
export type VoiceCleanupAbSlot = "a" | "b";

export interface VoiceCleanupCustomPreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly params: VoiceCleanupParams;
  readonly updatedAt: string;
}

export interface VoiceCleanupClipboard {
  readonly spec: VoiceCleanupSpec;
  readonly copiedAt: string;
}

export interface VoiceCleanupTrackAbState {
  readonly slotA: VoiceCleanupSpec | null;
  readonly slotB: VoiceCleanupSpec | null;
  readonly activeSlot: VoiceCleanupAbSlot | null;
}

export interface VoiceCleanupTrackHistory {
  readonly past: readonly VoiceCleanupTrackState[];
  readonly future: readonly VoiceCleanupTrackState[];
}

export interface VoiceCleanupPresetStoreState {
  readonly presets: readonly VoiceCleanupCustomPreset[];
  readonly clipboard: VoiceCleanupClipboard | null;
  readonly abByTrack: Readonly<Record<string, VoiceCleanupTrackAbState>>;
  readonly historyByTrack: Readonly<Record<string, VoiceCleanupTrackHistory>>;
}

export interface VoiceCleanupSaveResult {
  readonly ok: boolean;
  readonly preset?: VoiceCleanupCustomPreset;
  readonly error?: string;
}

export interface VoiceCleanupExportResult {
  readonly ok: boolean;
  readonly json?: string;
  readonly count?: number;
  readonly error?: string;
}

export interface VoiceCleanupImportResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly adjusted: number;
  readonly message: string;
}

export const EMPTY_VOICE_CLEANUP_AB_STATE: VoiceCleanupTrackAbState = Object.freeze({
  slotA: null,
  slotB: null,
  activeSlot: null,
});

export const EMPTY_VOICE_CLEANUP_HISTORY: VoiceCleanupTrackHistory = Object.freeze({
  past: Object.freeze([]),
  future: Object.freeze([]),
});

let customPresetIdSeq = 0;

function nextCustomPresetId(): string {
  customPresetIdSeq += 1;
  return `vcp_${Date.now().toString(36)}_${customPresetIdSeq.toString(36)}`;
}

export function stripControlChars(value: unknown): string {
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

export function normalizePresetNameKey(name: string): string {
  return stripControlChars(name).replace(/\s+/g, " ").toLowerCase();
}

const BUILT_IN_NAME_KEYS: ReadonlySet<string> = new Set(
  VOICE_CLEANUP_PRESETS.map((preset) => normalizePresetNameKey(preset.label)),
);

export function isBuiltInVoiceCleanupPresetName(name: string): boolean {
  return BUILT_IN_NAME_KEYS.has(normalizePresetNameKey(name));
}

function cloneSpec(spec: VoiceCleanupSpec): VoiceCleanupSpec {
  return { ...spec };
}

function cloneTrackState(state: VoiceCleanupTrackState): VoiceCleanupTrackState {
  return {
    spec: cloneSpec(state.spec),
    bypassCompare: Boolean(state.bypassCompare),
  };
}

function sortCustomPresets(
  presets: readonly VoiceCleanupCustomPreset[],
): VoiceCleanupCustomPreset[] {
  return [...presets].sort((a, b) => {
    if (a.favorite !== b.favorite) {
      return a.favorite ? -1 : 1;
    }
    const nameDiff = a.name.localeCompare(b.name, "ja");
    if (nameDiff !== 0) return nameDiff;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function filterCustomVoiceCleanupPresets(
  presets: readonly VoiceCleanupCustomPreset[],
  query: string,
  favoritesOnly = false,
): VoiceCleanupCustomPreset[] {
  const q = stripControlChars(query).toLowerCase();
  const filtered = presets.filter((preset) => {
    if (favoritesOnly && !preset.favorite) return false;
    if (!q) return true;
    return preset.name.toLowerCase().includes(q) || preset.note.toLowerCase().includes(q);
  });
  return sortCustomPresets(filtered);
}

export function filterBuiltInVoiceCleanupPresets(query: string): readonly VoiceCleanupPreset[] {
  const q = stripControlChars(query).toLowerCase();
  if (!q) return VOICE_CLEANUP_PRESETS;
  return VOICE_CLEANUP_PRESETS.filter(
    (preset) =>
      preset.label.toLowerCase().includes(q) || preset.description.toLowerCase().includes(q),
  );
}

function makeUniquePresetName(baseName: string, usedKeys: ReadonlySet<string>): string {
  const cleaned = stripControlChars(baseName) || "整音設定";
  let suffix = 2;
  while (suffix < 1_000) {
    const candidate = `${cleaned} (${suffix})`;
    if (!usedKeys.has(normalizePresetNameKey(candidate))) {
      return candidate;
    }
    suffix += 1;
  }
  return `${cleaned} (${Date.now().toString(36)})`;
}

function readPersistedPresets(): VoiceCleanupCustomPreset[] {
  const storage = resolveVoiceCleanupStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(VOICE_CLEANUP_PRESETS_STORAGE_KEY);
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
    const presets: VoiceCleanupCustomPreset[] = [];
    for (const item of parsed.presets) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Partial<VoiceCleanupCustomPreset>;
      const name = stripControlChars(obj.name);
      if (!name) continue;
      const nameKey = normalizePresetNameKey(name);
      if (BUILT_IN_NAME_KEYS.has(nameKey) || seenNames.has(nameKey)) continue;
      const rawId = typeof obj.id === "string" && obj.id.trim().length > 0 ? obj.id.trim() : null;
      const id = rawId && !seenIds.has(rawId) ? rawId : nextCustomPresetId();
      seenIds.add(id);
      seenNames.add(nameKey);
      const { params } = sanitizeVoiceCleanupParamsWithAudit(obj.params);
      const favorite = Boolean(obj.favorite) || favoriteIdSet.has(id);
      presets.push({
        id,
        name: name.slice(0, 80),
        note: stripControlChars(obj.note).slice(0, 200),
        favorite,
        params,
        updatedAt:
          typeof obj.updatedAt === "string" && obj.updatedAt.trim().length > 0
            ? obj.updatedAt
            : new Date().toISOString(),
      });
    }
    return sortCustomPresets(presets);
  } catch {
    return [];
  }
}

function writePersistedPresets(presets: readonly VoiceCleanupCustomPreset[]): void {
  const storage = resolveVoiceCleanupStorage();
  if (!storage) return;
  try {
    const favoriteIds = presets.filter((preset) => preset.favorite).map((preset) => preset.id);
    storage.setItem(
      VOICE_CLEANUP_PRESETS_STORAGE_KEY,
      JSON.stringify({
        schema: VOICE_CLEANUP_PACK_SCHEMA,
        presets,
        favoriteIds,
      }),
    );
  } catch {
    // Ignore storage quota or restricted mode failures
  }
}

function clearPersistedPresets(): void {
  const storage = resolveVoiceCleanupStorage();
  if (!storage) return;
  try {
    storage.removeItem(VOICE_CLEANUP_PRESETS_STORAGE_KEY);
  } catch {
    // Ignore removal errors
  }
}

let presetStoreState: VoiceCleanupPresetStoreState = {
  presets: readPersistedPresets(),
  clipboard: null,
  abByTrack: {},
  historyByTrack: {},
};

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitState(
  updater: (prev: VoiceCleanupPresetStoreState) => VoiceCleanupPresetStoreState,
  persistPresets = false,
): void {
  const next = updater(presetStoreState);
  if (next === presetStoreState) return;
  presetStoreState = next;
  if (persistPresets) {
    writePersistedPresets(presetStoreState.presets);
  }
  emitChange();
}

export function getVoiceCleanupPresetStoreState(): VoiceCleanupPresetStoreState {
  return presetStoreState;
}

export function subscribeVoiceCleanupPresetStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useVoiceCleanupPresetStore(): VoiceCleanupPresetStoreState {
  return useSyncExternalStore(
    subscribeVoiceCleanupPresetStore,
    getVoiceCleanupPresetStoreState,
    getVoiceCleanupPresetStoreState,
  );
}

export function exportVoiceCleanupPresetPackJson(
  presets: readonly VoiceCleanupCustomPreset[] = presetStoreState.presets,
): VoiceCleanupExportResult {
  if (presets.length === 0) {
    return {
      ok: false,
      error: "書き出す自作設定がありません。先に現在の整音設定を保存してください。",
    };
  }
  const payload = {
    schema: VOICE_CLEANUP_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    presets: presets.map((preset) => ({
      name: preset.name,
      note: preset.note,
      favorite: preset.favorite,
      params: cloneVoiceCleanupParams(preset.params),
    })),
  };
  return {
    ok: true,
    count: presets.length,
    json: JSON.stringify(payload, null, 2),
  };
}

export const voiceCleanupPresetActions = {
  saveCustomPreset(name: string, note: string, spec: VoiceCleanupSpec): VoiceCleanupSaveResult {
    const cleanedName = stripControlChars(name).slice(0, 80);
    if (!cleanedName) {
      return { ok: false, error: "設定名を入力してください。" };
    }
    const nameKey = normalizePresetNameKey(cleanedName);
    if (BUILT_IN_NAME_KEYS.has(nameKey)) {
      return {
        ok: false,
        error: "既定の収録プリセットと同じ名前は使用できません。別の名前を指定してください。",
      };
    }
    if (
      presetStoreState.presets.some((preset) => normalizePresetNameKey(preset.name) === nameKey)
    ) {
      return {
        ok: false,
        error: "同じ名前の自作設定がすでに存在します。別の名前を指定してください。",
      };
    }
    const preset: VoiceCleanupCustomPreset = {
      id: nextCustomPresetId(),
      name: cleanedName,
      note: stripControlChars(note).slice(0, 200),
      favorite: false,
      params: extractVoiceCleanupParams(spec),
      updatedAt: new Date().toISOString(),
    };
    commitState(
      (prev) => ({
        ...prev,
        presets: sortCustomPresets([...prev.presets, preset]),
      }),
      true,
    );
    return { ok: true, preset };
  },

  toggleFavorite(presetId: string): boolean {
    let nextFavorite = false;
    commitState((prev) => {
      const idx = prev.presets.findIndex((preset) => preset.id === presetId);
      if (idx === -1) return prev;
      const nextPresets = [...prev.presets];
      nextFavorite = !nextPresets[idx].favorite;
      nextPresets[idx] = {
        ...nextPresets[idx],
        favorite: nextFavorite,
      };
      return {
        ...prev,
        presets: sortCustomPresets(nextPresets),
      };
    }, true);
    return nextFavorite;
  },

  deleteCustomPreset(presetId: string): boolean {
    let deleted = false;
    commitState((prev) => {
      const nextPresets = prev.presets.filter((preset) => preset.id !== presetId);
      if (nextPresets.length === prev.presets.length) return prev;
      deleted = true;
      return {
        ...prev,
        presets: nextPresets,
      };
    }, true);
    return deleted;
  },

  importPresetPackJson(
    rawJson: string,
    duplicateMode: VoiceCleanupDuplicateMode,
  ): VoiceCleanupImportResult {
    const emptyResult = (error: string): VoiceCleanupImportResult => ({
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
      return emptyResult("取り込む共有データを貼り付けてください。");
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return emptyResult("共有データの形式が正しくないため取り込めません（破損JSON）。");
    }

    if (!parsed || typeof parsed !== "object") {
      return emptyResult("共有データの形式が正しくありません。");
    }

    const obj = parsed as { schema?: unknown; presets?: unknown };
    if (obj.schema !== VOICE_CLEANUP_PACK_SCHEMA) {
      return emptyResult("音声クリア化プリセットの共有データ形式ではありません。");
    }
    if (!Array.isArray(obj.presets) || obj.presets.length === 0) {
      return emptyResult("取り込む設定項目が空です。");
    }

    const nextPresets = [...presetStoreState.presets];
    const usedKeys = new Set<string>([
      ...BUILT_IN_NAME_KEYS,
      ...nextPresets.map((preset) => normalizePresetNameKey(preset.name)),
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
      const rawName = stripControlChars(item.name).slice(0, 80);
      if (!rawName) {
        skipped += 1;
        continue;
      }
      const rawNote = stripControlChars(item.note).slice(0, 200);
      const { params, adjusted: itemAdjusted } = sanitizeVoiceCleanupParamsWithAudit(item.params);
      if (itemAdjusted) {
        adjusted += 1;
      }
      const nameKey = normalizePresetNameKey(rawName);
      const hitsBuiltIn = BUILT_IN_NAME_KEYS.has(nameKey);
      const existingIndex = nextPresets.findIndex(
        (preset) => normalizePresetNameKey(preset.name) === nameKey,
      );

      if (hitsBuiltIn) {
        if (duplicateMode === "skip") {
          skipped += 1;
          continue;
        }
        // Protect built-in 5 presets even in overwrite mode by renaming safely.
        const uniqueName = makeUniquePresetName(rawName, usedKeys);
        usedKeys.add(normalizePresetNameKey(uniqueName));
        nextPresets.push({
          id: nextCustomPresetId(),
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
          const uniqueName = makeUniquePresetName(rawName, usedKeys);
          usedKeys.add(normalizePresetNameKey(uniqueName));
          nextPresets.push({
            id: nextCustomPresetId(),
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
        id: nextCustomPresetId(),
        name: rawName,
        note: rawNote,
        favorite: Boolean(item.favorite),
        params,
        updatedAt: nowIso,
      });
      added += 1;
    }

    if (added + overwritten + renamed + skipped === 0) {
      return emptyResult("取り込み可能な有効な設定項目が見つかりませんでした。");
    }

    commitState(
      (prev) => ({
        ...prev,
        presets: sortCustomPresets(nextPresets),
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

  copySpec(spec: VoiceCleanupSpec): VoiceCleanupClipboard {
    const clipboard: VoiceCleanupClipboard = {
      spec: cloneSpec(spec),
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

  captureSlotA(
    projectId: string | null | undefined,
    trackId: string | null | undefined,
    currentSpec: VoiceCleanupSpec,
  ): VoiceCleanupTrackAbState {
    const key = makeVoiceCleanupStorageKey(projectId, trackId);
    const nextAb: VoiceCleanupTrackAbState = {
      slotA: cloneSpec(currentSpec),
      slotB: null,
      activeSlot: "a",
    };
    commitState((prev) => ({
      ...prev,
      abByTrack: {
        ...prev.abByTrack,
        [key]: nextAb,
      },
    }));
    return nextAb;
  },

  toggleAbSlot(
    projectId: string | null | undefined,
    trackId: string | null | undefined,
    currentSpec: VoiceCleanupSpec,
  ): { targetSpec: VoiceCleanupSpec; targetSlot: VoiceCleanupAbSlot } | null {
    const key = makeVoiceCleanupStorageKey(projectId, trackId);
    const currentAb = presetStoreState.abByTrack[key];
    if (!currentAb?.slotA) {
      return null;
    }

    if (currentAb.activeSlot === "a") {
      if (currentAb.slotB) {
        commitState((prev) => ({
          ...prev,
          abByTrack: {
            ...prev.abByTrack,
            [key]: {
              ...currentAb,
              activeSlot: "b",
            },
          },
        }));
        return { targetSpec: cloneSpec(currentAb.slotB), targetSlot: "b" };
      }
      if (areVoiceCleanupSpecsEqual(currentAb.slotA, currentSpec)) {
        return null;
      }
      // First switch after editing: remember current edits as slot B and return to slot A.
      commitState((prev) => ({
        ...prev,
        abByTrack: {
          ...prev.abByTrack,
          [key]: {
            slotA: currentAb.slotA,
            slotB: cloneSpec(currentSpec),
            activeSlot: "a",
          },
        },
      }));
      return { targetSpec: cloneSpec(currentAb.slotA), targetSlot: "a" };
    }

    // Currently on B: save latest live tweaks to slot B and jump to slot A.
    commitState((prev) => ({
      ...prev,
      abByTrack: {
        ...prev.abByTrack,
        [key]: {
          slotA: currentAb.slotA,
          slotB: cloneSpec(currentSpec),
          activeSlot: "a",
        },
      },
    }));
    return { targetSpec: cloneSpec(currentAb.slotA), targetSlot: "a" };
  },

  clearAbSlots(projectId: string | null | undefined, trackId: string | null | undefined): void {
    const key = makeVoiceCleanupStorageKey(projectId, trackId);
    commitState((prev) => {
      if (!(key in prev.abByTrack)) return prev;
      const nextMap = { ...prev.abByTrack };
      delete nextMap[key];
      return {
        ...prev,
        abByTrack: nextMap,
      };
    });
  },

  recordHistory(
    projectId: string | null | undefined,
    trackId: string | null | undefined,
    beforeState: VoiceCleanupTrackState,
    afterState: VoiceCleanupTrackState,
  ): void {
    if (areVoiceCleanupSpecsEqual(beforeState.spec, afterState.spec)) {
      return;
    }
    const key = makeVoiceCleanupStorageKey(projectId, trackId);
    commitState((prev) => {
      const existing = prev.historyByTrack[key] ?? EMPTY_VOICE_CLEANUP_HISTORY;
      const nextPast = [...existing.past, cloneTrackState(beforeState)];
      if (nextPast.length > VOICE_CLEANUP_UNDO_LIMIT) {
        nextPast.splice(0, nextPast.length - VOICE_CLEANUP_UNDO_LIMIT);
      }
      return {
        ...prev,
        historyByTrack: {
          ...prev.historyByTrack,
          [key]: {
            past: nextPast,
            future: [],
          },
        },
      };
    });
  },

  undo(
    projectId: string | null | undefined,
    trackId: string | null | undefined,
    currentState: VoiceCleanupTrackState,
  ): VoiceCleanupTrackState | null {
    const key = makeVoiceCleanupStorageKey(projectId, trackId);
    const existing = presetStoreState.historyByTrack[key];
    if (!existing || existing.past.length === 0) {
      return null;
    }
    const target = existing.past[existing.past.length - 1];
    const nextPast = existing.past.slice(0, -1);
    const nextFuture = [cloneTrackState(currentState), ...existing.future].slice(
      0,
      VOICE_CLEANUP_UNDO_LIMIT,
    );
    commitState((prev) => ({
      ...prev,
      historyByTrack: {
        ...prev.historyByTrack,
        [key]: {
          past: nextPast,
          future: nextFuture,
        },
      },
    }));
    return cloneTrackState(target);
  },

  redo(
    projectId: string | null | undefined,
    trackId: string | null | undefined,
    currentState: VoiceCleanupTrackState,
  ): VoiceCleanupTrackState | null {
    const key = makeVoiceCleanupStorageKey(projectId, trackId);
    const existing = presetStoreState.historyByTrack[key];
    if (!existing || existing.future.length === 0) {
      return null;
    }
    const target = existing.future[0];
    const nextFuture = existing.future.slice(1);
    const nextPast = [...existing.past, cloneTrackState(currentState)];
    if (nextPast.length > VOICE_CLEANUP_UNDO_LIMIT) {
      nextPast.splice(0, nextPast.length - VOICE_CLEANUP_UNDO_LIMIT);
    }
    commitState((prev) => ({
      ...prev,
      historyByTrack: {
        ...prev.historyByTrack,
        [key]: {
          past: nextPast,
          future: nextFuture,
        },
      },
    }));
    return cloneTrackState(target);
  },

  hydrateFromStorage(): VoiceCleanupPresetStoreState {
    presetStoreState = {
      ...presetStoreState,
      presets: readPersistedPresets(),
    };
    emitChange();
    return presetStoreState;
  },

  resetStoreForTests(clearStorage = true): void {
    if (clearStorage) {
      clearPersistedPresets();
    }
    presetStoreState = {
      presets: [],
      clipboard: null,
      abByTrack: {},
      historyByTrack: {},
    };
    emitChange();
  },
};
