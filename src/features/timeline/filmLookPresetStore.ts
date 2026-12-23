/**
 * Persistent store for custom Film Look recipes, cross-clip clipboard,
 * and sanitized JSON pack export/import (Issue #746).
 */

import { useSyncExternalStore } from "react";
import {
  cloneFilmLookParams,
  extractFilmLookParams,
  FILM_LOOK_PRESETS,
  type FilmLookParams,
  type FilmLookSpec,
  sanitizeFilmLookParamsWithAudit,
} from "./filmLookEngine";
import { resolveFilmLookStorage } from "./filmLookStore";

export const FILM_LOOK_PRESETS_STORAGE_KEY = "shitateya.timeline.filmLookPresets.v1";
export const FILM_LOOK_PACK_SCHEMA = "shitateya.filmLookPresets.v1";
export const FILM_LOOK_UNDO_LIMIT = 50;

export type FilmLookDuplicateMode = "skip" | "overwrite" | "rename";

export interface FilmLookCustomRecipe {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly params: FilmLookParams;
  readonly updatedAt: string;
}

export interface FilmLookClipboard {
  readonly spec: FilmLookSpec;
  readonly copiedAt: string;
}

export interface FilmLookPresetStoreState {
  readonly recipes: readonly FilmLookCustomRecipe[];
  readonly clipboard: FilmLookClipboard | null;
}

export interface FilmLookSaveResult {
  readonly ok: boolean;
  readonly recipe?: FilmLookCustomRecipe;
  readonly error?: string;
}

export interface FilmLookExportResult {
  readonly ok: boolean;
  readonly json?: string;
  readonly count?: number;
  readonly error?: string;
}

export interface FilmLookImportResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly added: number;
  readonly overwritten: number;
  readonly renamed: number;
  readonly skipped: number;
  readonly adjusted: number;
  readonly message: string;
}

let recipeIdSeq = 0;

function nextRecipeId(): string {
  recipeIdSeq += 1;
  return `flp_${Date.now().toString(36)}_${recipeIdSeq.toString(36)}`;
}

export function stripFilmLookControlChars(value: unknown): string {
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

export function normalizeFilmLookRecipeNameKey(name: string): string {
  return stripFilmLookControlChars(name).replace(/\s+/g, " ").toLowerCase();
}

const BUILT_IN_NAME_KEYS: ReadonlySet<string> = new Set(
  FILM_LOOK_PRESETS.flatMap((preset) => [
    normalizeFilmLookRecipeNameKey(preset.label),
    normalizeFilmLookRecipeNameKey(preset.shortLabel),
  ]),
);

export function isBuiltInFilmLookName(name: string): boolean {
  return BUILT_IN_NAME_KEYS.has(normalizeFilmLookRecipeNameKey(name));
}

function sortRecipes(recipes: readonly FilmLookCustomRecipe[]): FilmLookCustomRecipe[] {
  return [...recipes].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    const diff = a.name.localeCompare(b.name, "ja");
    if (diff !== 0) return diff;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function filterFilmLookRecipes(
  recipes: readonly FilmLookCustomRecipe[],
  query: string,
  favoritesOnly = false,
): FilmLookCustomRecipe[] {
  const q = stripFilmLookControlChars(query).toLowerCase();
  const filtered = recipes.filter((recipe) => {
    if (favoritesOnly && !recipe.favorite) return false;
    if (!q) return true;
    return recipe.name.toLowerCase().includes(q) || recipe.note.toLowerCase().includes(q);
  });
  return sortRecipes(filtered);
}

function makeUniqueRecipeName(baseName: string, usedKeys: ReadonlySet<string>): string {
  const cleaned = stripFilmLookControlChars(baseName) || "フィルムレシピ";
  let suffix = 2;
  while (suffix < 1_000) {
    const candidate = `${cleaned} (${suffix})`;
    if (!usedKeys.has(normalizeFilmLookRecipeNameKey(candidate))) {
      return candidate;
    }
    suffix += 1;
  }
  return `${cleaned} (${Date.now().toString(36)})`;
}

function readPersistedRecipes(): FilmLookCustomRecipe[] {
  const storage = resolveFilmLookStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(FILM_LOOK_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { recipes?: unknown; favoriteIds?: unknown };
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.recipes)) {
      return [];
    }
    const favoriteIdSet = new Set<string>(
      Array.isArray(parsed.favoriteIds)
        ? parsed.favoriteIds.filter((item): item is string => typeof item === "string")
        : [],
    );
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const restored: FilmLookCustomRecipe[] = [];
    for (const item of parsed.recipes) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Partial<FilmLookCustomRecipe>;
      const name = stripFilmLookControlChars(obj.name).slice(0, 80);
      if (!name) continue;
      const nameKey = normalizeFilmLookRecipeNameKey(name);
      if (BUILT_IN_NAME_KEYS.has(nameKey) || seenNames.has(nameKey)) continue;
      const rawId = typeof obj.id === "string" && obj.id.trim().length > 0 ? obj.id.trim() : null;
      const id = rawId && !seenIds.has(rawId) ? rawId : nextRecipeId();
      seenIds.add(id);
      seenNames.add(nameKey);
      const { params } = sanitizeFilmLookParamsWithAudit(obj.params);
      restored.push({
        id,
        name,
        note: stripFilmLookControlChars(obj.note).slice(0, 200),
        favorite: Boolean(obj.favorite) || favoriteIdSet.has(id),
        params,
        updatedAt:
          typeof obj.updatedAt === "string" && obj.updatedAt.trim().length > 0
            ? obj.updatedAt
            : new Date().toISOString(),
      });
    }
    return sortRecipes(restored);
  } catch {
    return [];
  }
}

function writePersistedRecipes(recipes: readonly FilmLookCustomRecipe[]): void {
  const storage = resolveFilmLookStorage();
  if (!storage) return;
  try {
    const favoriteIds = recipes.filter((r) => r.favorite).map((r) => r.id);
    storage.setItem(
      FILM_LOOK_PRESETS_STORAGE_KEY,
      JSON.stringify({
        schema: FILM_LOOK_PACK_SCHEMA,
        recipes,
        favoriteIds,
      }),
    );
  } catch {
    // Ignore quota or restricted browsing errors
  }
}

function clearPersistedRecipes(): void {
  const storage = resolveFilmLookStorage();
  if (!storage) return;
  try {
    storage.removeItem(FILM_LOOK_PRESETS_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

let storeState: FilmLookPresetStoreState = {
  recipes: readPersistedRecipes(),
  clipboard: null,
};

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitState(
  updater: (prev: FilmLookPresetStoreState) => FilmLookPresetStoreState,
  persistRecipes = false,
): void {
  const next = updater(storeState);
  if (next === storeState) return;
  storeState = next;
  if (persistRecipes) {
    writePersistedRecipes(storeState.recipes);
  }
  emitChange();
}

export function getFilmLookPresetStoreState(): FilmLookPresetStoreState {
  return storeState;
}

export function subscribeFilmLookPresetStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFilmLookPresetStore(): FilmLookPresetStoreState {
  return useSyncExternalStore(
    subscribeFilmLookPresetStore,
    getFilmLookPresetStoreState,
    getFilmLookPresetStoreState,
  );
}

export function exportFilmLookPresetPackJson(
  recipes: readonly FilmLookCustomRecipe[] = storeState.recipes,
): FilmLookExportResult {
  if (recipes.length === 0) {
    return {
      ok: false,
      error: "書き出す自作レシピがありません。先に現在の質感を保存してください。",
    };
  }
  const payload = {
    schema: FILM_LOOK_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    recipes: recipes.map((recipe) => ({
      name: recipe.name,
      note: recipe.note,
      favorite: recipe.favorite,
      params: cloneFilmLookParams(recipe.params),
    })),
  };
  return {
    ok: true,
    count: recipes.length,
    json: JSON.stringify(payload, null, 2),
  };
}

export const filmLookPresetActions = {
  saveRecipe(name: string, note: string, spec: FilmLookSpec): FilmLookSaveResult {
    const cleanedName = stripFilmLookControlChars(name).slice(0, 80);
    if (!cleanedName) {
      return { ok: false, error: "レシピ名を入力してください。" };
    }
    const nameKey = normalizeFilmLookRecipeNameKey(cleanedName);
    if (BUILT_IN_NAME_KEYS.has(nameKey)) {
      return {
        ok: false,
        error: "既定のシネマプリセットと同じ名前は使用できません。",
      };
    }
    if (
      storeState.recipes.some((recipe) => normalizeFilmLookRecipeNameKey(recipe.name) === nameKey)
    ) {
      return {
        ok: false,
        error: "同じ名前の自作レシピがすでに存在します。",
      };
    }
    const recipe: FilmLookCustomRecipe = {
      id: nextRecipeId(),
      name: cleanedName,
      note: stripFilmLookControlChars(note).slice(0, 200),
      favorite: false,
      params: extractFilmLookParams(spec),
      updatedAt: new Date().toISOString(),
    };
    commitState(
      (prev) => ({
        ...prev,
        recipes: sortRecipes([...prev.recipes, recipe]),
      }),
      true,
    );
    return { ok: true, recipe };
  },

  toggleFavorite(recipeId: string): boolean {
    let nextFav = false;
    commitState((prev) => {
      const idx = prev.recipes.findIndex((r) => r.id === recipeId);
      if (idx === -1) return prev;
      const nextRecipes = [...prev.recipes];
      nextFav = !nextRecipes[idx].favorite;
      nextRecipes[idx] = { ...nextRecipes[idx], favorite: nextFav };
      return {
        ...prev,
        recipes: sortRecipes(nextRecipes),
      };
    }, true);
    return nextFav;
  },

  deleteRecipe(recipeId: string): boolean {
    let deleted = false;
    commitState((prev) => {
      const nextRecipes = prev.recipes.filter((r) => r.id !== recipeId);
      if (nextRecipes.length === prev.recipes.length) return prev;
      deleted = true;
      return {
        ...prev,
        recipes: nextRecipes,
      };
    }, true);
    return deleted;
  },

  copySpec(spec: FilmLookSpec): FilmLookClipboard {
    const clipboard: FilmLookClipboard = {
      spec: { ...spec },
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
    duplicateMode: FilmLookDuplicateMode,
  ): FilmLookImportResult {
    const fail = (error: string): FilmLookImportResult => ({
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
    const obj = parsed as { schema?: unknown; recipes?: unknown };
    if (obj.schema !== FILM_LOOK_PACK_SCHEMA) {
      return fail("フィルムルック共有パックの形式ではありません。");
    }
    if (!Array.isArray(obj.recipes) || obj.recipes.length === 0) {
      return fail("取り込むレシピ項目が空です。");
    }

    const nextRecipes = [...storeState.recipes];
    const usedKeys = new Set<string>([
      ...BUILT_IN_NAME_KEYS,
      ...nextRecipes.map((r) => normalizeFilmLookRecipeNameKey(r.name)),
    ]);

    let added = 0;
    let overwritten = 0;
    let renamed = 0;
    let skipped = 0;
    let adjusted = 0;
    const nowIso = new Date().toISOString();

    for (const rawItem of obj.recipes) {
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
      const rawName = stripFilmLookControlChars(item.name).slice(0, 80);
      if (!rawName) {
        skipped += 1;
        continue;
      }
      const rawNote = stripFilmLookControlChars(item.note).slice(0, 200);
      const { params, adjusted: itemAdjusted } = sanitizeFilmLookParamsWithAudit(item.params);
      if (itemAdjusted) adjusted += 1;

      const nameKey = normalizeFilmLookRecipeNameKey(rawName);
      const hitsBuiltIn = BUILT_IN_NAME_KEYS.has(nameKey);
      const existingIndex = nextRecipes.findIndex(
        (r) => normalizeFilmLookRecipeNameKey(r.name) === nameKey,
      );

      if (hitsBuiltIn) {
        if (duplicateMode === "skip") {
          skipped += 1;
          continue;
        }
        const uniqueName = makeUniqueRecipeName(rawName, usedKeys);
        usedKeys.add(normalizeFilmLookRecipeNameKey(uniqueName));
        nextRecipes.push({
          id: nextRecipeId(),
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
          const existing = nextRecipes[existingIndex];
          nextRecipes[existingIndex] = {
            ...existing,
            note: rawNote,
            params,
            updatedAt: nowIso,
          };
          overwritten += 1;
        } else {
          const uniqueName = makeUniqueRecipeName(rawName, usedKeys);
          usedKeys.add(normalizeFilmLookRecipeNameKey(uniqueName));
          nextRecipes.push({
            id: nextRecipeId(),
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
      nextRecipes.push({
        id: nextRecipeId(),
        name: rawName,
        note: rawNote,
        favorite: Boolean(item.favorite),
        params,
        updatedAt: nowIso,
      });
      added += 1;
    }

    if (added + overwritten + renamed + skipped === 0) {
      return fail("取り込み可能な有効なレシピが見つかりませんでした。");
    }

    commitState(
      (prev) => ({
        ...prev,
        recipes: sortRecipes(nextRecipes),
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

  hydrateFromStorage(): FilmLookPresetStoreState {
    storeState = {
      ...storeState,
      recipes: readPersistedRecipes(),
    };
    emitChange();
    return storeState;
  },

  resetStoreForTests(clearStorage = true): void {
    if (clearStorage) {
      clearPersistedRecipes();
    }
    storeState = {
      recipes: [],
      clipboard: null,
    };
    emitChange();
  },
};
