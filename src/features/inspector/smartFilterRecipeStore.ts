import {
  cloneSmartFilterEntry,
  cloneSmartFilterStackWithNewIds,
  getSmartFilterMeta,
  normalizeSmartFilterStack,
  SMART_FILTER_CATALOG,
  type SmartFilterEntry,
  type SmartFilterKind,
  type SmartFilterStack,
} from "../photo/smartFilterMath";

export const SMART_FILTER_RECIPES_STORAGE_KEY = "shitateya.smartFilterRecipes.v1";
export const SMART_FILTER_FAVORITES_STORAGE_KEY = "shitateya.smartFilterFavoriteIds.v1";
export const SMART_FILTER_RECIPE_PACK_FORMAT = "shitateya-smart-filter-recipes";
export const SMART_FILTER_RECIPE_PACK_VERSION = 1;
export const MAX_SMART_FILTER_HISTORY = 40;

const VALID_FILTER_KINDS: ReadonlySet<string> = new Set<SmartFilterKind>(
  SMART_FILTER_CATALOG.map((item) => item.kind),
);

export interface SmartFilterRecipe {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly stack: SmartFilterStack;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface SmartFilterRecipeState {
  readonly recipes: readonly SmartFilterRecipe[];
  readonly favoriteIds: readonly string[];
}

export type SmartFilterDuplicateMode = "skip" | "rename" | "overwrite";

export interface SmartFilterStackHistory {
  readonly past: readonly SmartFilterStack[];
  readonly future: readonly SmartFilterStack[];
}

export type SaveSmartFilterRecipeResult =
  | {
      readonly ok: true;
      readonly state: SmartFilterRecipeState;
      readonly recipe: SmartFilterRecipe;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export type ExportSmartFilterRecipePackResult =
  | {
      readonly ok: true;
      readonly json: string;
      readonly count: number;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export interface ImportSmartFilterRecipePackResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly rejected: number;
  readonly state: SmartFilterRecipeState;
}

let nextRecipeSeq = 1;
let sharedClipboardStack: SmartFilterStack | null = null;
const clipboardListeners = new Set<() => void>();

function generateRecipeId(): string {
  const seq = nextRecipeSeq;
  nextRecipeSeq += 1;
  return `sfr_${Date.now().toString(36)}_${seq}`;
}

export function normalizeRecipeNameKey(name: string): string {
  return name.trim().toLocaleLowerCase("ja");
}

function getDefaultStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function cloneRecipe(recipe: SmartFilterRecipe): SmartFilterRecipe {
  return {
    ...recipe,
    stack: cloneSmartFilterStackWithNewIds(recipe.stack),
  };
}

function cloneRecipeWithSameIds(recipe: SmartFilterRecipe): SmartFilterRecipe {
  return {
    ...recipe,
    stack: {
      bypass: Boolean(recipe.stack.bypass),
      filters: recipe.stack.filters.map((entry) => cloneSmartFilterEntry(entry, entry.id)),
    },
  };
}

export function createEmptySmartFilterRecipeState(): SmartFilterRecipeState {
  return { recipes: [], favoriteIds: [] };
}

function sanitizeStackFilters(rawBypass: unknown, rawFilters: unknown): SmartFilterStack | null {
  if (!Array.isArray(rawFilters) || rawFilters.length === 0) {
    return null;
  }
  const knownFilters: unknown[] = [];
  for (const item of rawFilters) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Record<string, unknown>;
    if (typeof candidate.kind !== "string" || !VALID_FILTER_KINDS.has(candidate.kind)) {
      continue;
    }
    knownFilters.push({
      kind: candidate.kind,
      enabled: typeof candidate.enabled === "boolean" ? candidate.enabled : true,
      params: candidate.params && typeof candidate.params === "object" ? candidate.params : {},
    });
  }
  if (knownFilters.length === 0) {
    return null;
  }
  const normalized = normalizeSmartFilterStack({
    bypass: typeof rawBypass === "boolean" ? rawBypass : false,
    filters: knownFilters,
  });
  if (normalized.filters.length === 0) {
    return null;
  }
  // Assign fresh IDs with the actual filter kind prefix.
  return cloneSmartFilterStackWithNewIds(normalized);
}

export function countActiveFavoriteRecipes(state: SmartFilterRecipeState): number {
  const validIds = new Set(state.recipes.map((recipe) => recipe.id));
  const seen = new Set<string>();
  let count = 0;
  for (const id of state.favoriteIds) {
    if (validIds.has(id) && !seen.has(id)) {
      seen.add(id);
      count += 1;
    }
  }
  return count;
}

export function loadSmartFilterRecipeState(storage?: Storage | null): SmartFilterRecipeState {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return createEmptySmartFilterRecipeState();

  try {
    const rawRecipes = target.getItem(SMART_FILTER_RECIPES_STORAGE_KEY);
    const parsedRecipes: unknown = rawRecipes ? JSON.parse(rawRecipes) : [];
    const recipes: SmartFilterRecipe[] = [];
    const seenNames = new Set<string>();
    const seenIds = new Set<string>();

    if (Array.isArray(parsedRecipes)) {
      for (const item of parsedRecipes) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const name = typeof rec.name === "string" ? rec.name.trim() : "";
        if (!name) continue;
        const nameKey = normalizeRecipeNameKey(name);
        if (seenNames.has(nameKey)) continue;

        const stackRaw = rec.stack;
        if (!stackRaw || typeof stackRaw !== "object") continue;
        const stackObj = stackRaw as Record<string, unknown>;
        const stack = sanitizeStackFilters(stackObj.bypass, stackObj.filters);
        if (!stack) continue;

        const rawId = typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim() : "";
        const id = rawId && !seenIds.has(rawId) ? rawId : generateRecipeId();
        seenIds.add(id);
        seenNames.add(nameKey);

        const now = new Date().toISOString();
        recipes.push({
          id,
          name,
          memo: typeof rec.memo === "string" ? rec.memo.trim().slice(0, 240) : "",
          stack,
          createdAt: typeof rec.createdAt === "string" ? rec.createdAt : now,
          updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : now,
        });
      }
    }

    const rawFavs = target.getItem(SMART_FILTER_FAVORITES_STORAGE_KEY);
    const parsedFavs: unknown = rawFavs ? JSON.parse(rawFavs) : [];
    const favoriteIds: string[] = [];
    const seenFavs = new Set<string>();
    if (Array.isArray(parsedFavs)) {
      for (const id of parsedFavs) {
        if (typeof id === "string" && seenIds.has(id) && !seenFavs.has(id)) {
          seenFavs.add(id);
          favoriteIds.push(id);
        }
      }
    }

    return { recipes, favoriteIds };
  } catch {
    return createEmptySmartFilterRecipeState();
  }
}

export function saveSmartFilterRecipeState(
  state: SmartFilterRecipeState,
  storage?: Storage | null,
): void {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return;
  try {
    const validIds = new Set(state.recipes.map((r) => r.id));
    const cleanFavs = Array.from(new Set(state.favoriteIds.filter((id) => validIds.has(id))));
    target.setItem(SMART_FILTER_RECIPES_STORAGE_KEY, JSON.stringify(state.recipes));
    target.setItem(SMART_FILTER_FAVORITES_STORAGE_KEY, JSON.stringify(cleanFavs));
  } catch {
    // Ignore storage quota / privacy mode failures cleanly.
  }
}

export function saveSmartFilterRecipe(
  state: SmartFilterRecipeState,
  input: {
    name: string;
    memo?: string;
    stack: SmartFilterStack;
  },
): SaveSmartFilterRecipeResult {
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    return { ok: false, error: "レシピ名を入力してください" };
  }
  if (input.stack.filters.length === 0) {
    return { ok: false, error: "1段以上のフィルターを追加してから保存してください" };
  }
  const nameKey = normalizeRecipeNameKey(trimmedName);
  if (state.recipes.some((recipe) => normalizeRecipeNameKey(recipe.name) === nameKey)) {
    return { ok: false, error: `同じ名前のレシピ「${trimmedName}」が既に存在します` };
  }

  const now = new Date().toISOString();
  const recipe: SmartFilterRecipe = {
    id: generateRecipeId(),
    name: trimmedName.slice(0, 64),
    memo: (input.memo ?? "").trim().slice(0, 240),
    stack: cloneSmartFilterStackWithNewIds(input.stack),
    createdAt: now,
    updatedAt: now,
  };
  return {
    ok: true,
    recipe: cloneRecipe(recipe),
    state: {
      recipes: [recipe, ...state.recipes],
      favoriteIds: state.favoriteIds,
    },
  };
}

export function deleteSmartFilterRecipe(
  state: SmartFilterRecipeState,
  recipeId: string,
): SmartFilterRecipeState {
  const nextRecipes = state.recipes.filter((recipe) => recipe.id !== recipeId);
  if (nextRecipes.length === state.recipes.length) {
    return state;
  }
  return {
    recipes: nextRecipes,
    favoriteIds: state.favoriteIds.filter((id) => id !== recipeId),
  };
}

export function toggleSmartFilterRecipeFavorite(
  state: SmartFilterRecipeState,
  recipeId: string,
): SmartFilterRecipeState {
  if (!state.recipes.some((recipe) => recipe.id === recipeId)) {
    return state;
  }
  const exists = state.favoriteIds.includes(recipeId);
  const nextFavs = exists
    ? state.favoriteIds.filter((id) => id !== recipeId)
    : [...state.favoriteIds, recipeId];
  return {
    recipes: state.recipes,
    favoriteIds: nextFavs,
  };
}

export function filterAndSortSmartFilterRecipes(
  state: SmartFilterRecipeState,
  query: string,
  favoritesOnly: boolean,
): SmartFilterRecipe[] {
  const favSet = new Set(state.favoriteIds);
  const q = query.trim().toLocaleLowerCase("ja");

  return state.recipes
    .filter((recipe) => {
      if (favoritesOnly && !favSet.has(recipe.id)) return false;
      if (!q) return true;
      if (recipe.name.toLocaleLowerCase("ja").includes(q)) return true;
      if (recipe.memo.toLocaleLowerCase("ja").includes(q)) return true;
      return recipe.stack.filters.some((entry) =>
        getSmartFilterMeta(entry.kind).label.toLocaleLowerCase("ja").includes(q),
      );
    })
    .slice()
    .sort((a, b) => {
      const aFav = favSet.has(a.id) ? 1 : 0;
      const bFav = favSet.has(b.id) ? 1 : 0;
      if (aFav !== bFav) return bFav - aFav;
      if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
      return a.name.localeCompare(b.name, "ja");
    });
}

function stripEntryForExport(entry: SmartFilterEntry): {
  kind: SmartFilterKind;
  enabled: boolean;
  params: Record<string, unknown>;
} {
  const cloned = cloneSmartFilterEntry(entry, entry.id);
  return {
    kind: cloned.kind,
    enabled: Boolean(cloned.enabled),
    params: cloned.params as unknown as Record<string, unknown>,
  };
}

export function exportSmartFilterRecipePackJson(
  recipes: readonly SmartFilterRecipe[],
): ExportSmartFilterRecipePackResult {
  if (recipes.length === 0) {
    return { ok: false, error: "書き出す自作レシピがまだありません" };
  }
  const payload = {
    format: SMART_FILTER_RECIPE_PACK_FORMAT,
    version: SMART_FILTER_RECIPE_PACK_VERSION,
    recipes: recipes.map((recipe) => ({
      name: recipe.name,
      memo: recipe.memo,
      bypass: Boolean(recipe.stack.bypass),
      filters: recipe.stack.filters.map(stripEntryForExport),
    })),
  };
  return {
    ok: true,
    count: recipes.length,
    json: JSON.stringify(payload, null, 2),
  };
}

function generateUniqueRecipeName(baseName: string, takenKeys: ReadonlySet<string>): string {
  const cleanBase = baseName.trim().slice(0, 56) || "レシピ";
  let suffix = 2;
  while (takenKeys.has(normalizeRecipeNameKey(`${cleanBase} (${suffix})`))) {
    suffix += 1;
  }
  return `${cleanBase} (${suffix})`;
}

export function importSmartFilterRecipePackJson(
  state: SmartFilterRecipeState,
  rawJson: string,
  duplicateMode: SmartFilterDuplicateMode,
): ImportSmartFilterRecipePackResult {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: "取り込む JSON データを入力してください",
      added: 0,
      overwritten: 0,
      skipped: 0,
      rejected: 0,
      state,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      error: "JSON の形式が正しくありません",
      added: 0,
      overwritten: 0,
      skipped: 0,
      rejected: 0,
      state,
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      error: "レシピパックの構造が正しくありません",
      added: 0,
      overwritten: 0,
      skipped: 0,
      rejected: 0,
      state,
    };
  }

  const root = parsed as Record<string, unknown>;
  if (!Array.isArray(root.recipes)) {
    return {
      ok: false,
      error: "レシピ一覧が見つかりません",
      added: 0,
      overwritten: 0,
      skipped: 0,
      rejected: 0,
      state,
    };
  }

  const nextRecipes = state.recipes.map(cloneRecipeWithSameIds);
  const indexByName = new Map<string, number>();
  const takenKeys = new Set<string>();
  nextRecipes.forEach((recipe, idx) => {
    const key = normalizeRecipeNameKey(recipe.name);
    indexByName.set(key, idx);
    takenKeys.add(key);
  });

  let added = 0;
  let overwritten = 0;
  let skipped = 0;
  let rejected = 0;
  const now = new Date().toISOString();

  for (const item of root.recipes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      rejected += 1;
      continue;
    }
    const rawRec = item as Record<string, unknown>;
    const rawName = typeof rawRec.name === "string" ? rawRec.name.trim().slice(0, 64) : "";
    if (!rawName) {
      rejected += 1;
      continue;
    }
    const stack = sanitizeStackFilters(rawRec.bypass, rawRec.filters);
    if (!stack) {
      rejected += 1;
      continue;
    }
    const memo = typeof rawRec.memo === "string" ? rawRec.memo.trim().slice(0, 240) : "";
    const key = normalizeRecipeNameKey(rawName);
    const existingIdx = indexByName.get(key);

    if (existingIdx !== undefined) {
      if (duplicateMode === "skip") {
        skipped += 1;
        continue;
      }
      if (duplicateMode === "overwrite") {
        const existing = nextRecipes[existingIdx];
        // Preserve existing recipe ID so favorite status remains intact.
        nextRecipes[existingIdx] = {
          ...existing,
          name: existing.name,
          memo,
          stack,
          updatedAt: now,
        };
        overwritten += 1;
        continue;
      }
      // duplicateMode === "rename"
      const uniqueName = generateUniqueRecipeName(rawName, takenKeys);
      const uniqueKey = normalizeRecipeNameKey(uniqueName);
      const created: SmartFilterRecipe = {
        id: generateRecipeId(),
        name: uniqueName,
        memo,
        stack,
        createdAt: now,
        updatedAt: now,
      };
      indexByName.set(uniqueKey, nextRecipes.length);
      takenKeys.add(uniqueKey);
      nextRecipes.push(created);
      added += 1;
      continue;
    }

    const created: SmartFilterRecipe = {
      id: generateRecipeId(),
      name: rawName,
      memo,
      stack,
      createdAt: now,
      updatedAt: now,
    };
    indexByName.set(key, nextRecipes.length);
    takenKeys.add(key);
    nextRecipes.push(created);
    added += 1;
  }

  return {
    ok: true,
    added,
    overwritten,
    skipped,
    rejected,
    state: {
      recipes: nextRecipes,
      favoriteIds: state.favoriteIds,
    },
  };
}

// ---------------------------------------------------------------------------
// Cross-layer Smart Filter Stack Clipboard (Deep-isolated)
// ---------------------------------------------------------------------------

function notifyClipboardListeners(): void {
  for (const listener of clipboardListeners) {
    listener();
  }
}

export function copySmartFilterStackToClipboard(
  stack: SmartFilterStack,
): { ok: true; count: number } | { ok: false; error: string } {
  if (stack.filters.length === 0) {
    return { ok: false, error: "コピーするフィルターがありません" };
  }
  sharedClipboardStack = cloneSmartFilterStackWithNewIds(stack);
  notifyClipboardListeners();
  return { ok: true, count: sharedClipboardStack.filters.length };
}

export function getSmartFilterClipboard(): SmartFilterStack | null {
  return sharedClipboardStack ? cloneSmartFilterStackWithNewIds(sharedClipboardStack) : null;
}

export function getSmartFilterClipboardCount(): number {
  return sharedClipboardStack ? sharedClipboardStack.filters.length : 0;
}

export function subscribeSmartFilterClipboard(listener: () => void): () => void {
  clipboardListeners.add(listener);
  return () => {
    clipboardListeners.delete(listener);
  };
}

export function clearSmartFilterClipboard(): void {
  sharedClipboardStack = null;
  notifyClipboardListeners();
}

// ---------------------------------------------------------------------------
// Dedicated Per-Layer Undo / Redo History
// ---------------------------------------------------------------------------

export function areSmartFilterStacksEqual(a: SmartFilterStack, b: SmartFilterStack): boolean {
  if (a === b) return true;
  if (Boolean(a.bypass) !== Boolean(b.bypass)) return false;
  if (a.filters.length !== b.filters.length) return false;
  return JSON.stringify(a.filters) === JSON.stringify(b.filters);
}

function cloneStackSnapshot(stack: SmartFilterStack): SmartFilterStack {
  return {
    bypass: Boolean(stack.bypass),
    filters: stack.filters.map((entry) => cloneSmartFilterEntry(entry, entry.id)),
  };
}

export function createSmartFilterHistory(): SmartFilterStackHistory {
  return { past: [], future: [] };
}

export function recordSmartFilterHistory(
  history: SmartFilterStackHistory,
  prevStack: SmartFilterStack,
  nextStack: SmartFilterStack,
  maxEntries: number = MAX_SMART_FILTER_HISTORY,
): SmartFilterStackHistory {
  if (areSmartFilterStacksEqual(prevStack, nextStack)) {
    return history;
  }
  const nextPast = [...history.past, cloneStackSnapshot(prevStack)];
  if (nextPast.length > maxEntries) {
    nextPast.splice(0, nextPast.length - maxEntries);
  }
  return { past: nextPast, future: [] };
}

export function undoSmartFilterHistory(
  history: SmartFilterStackHistory,
  currentStack: SmartFilterStack,
): { history: SmartFilterStackHistory; stack: SmartFilterStack | null } {
  if (history.past.length === 0) {
    return { history, stack: null };
  }
  const target = history.past[history.past.length - 1];
  return {
    history: {
      past: history.past.slice(0, -1),
      future: [...history.future, cloneStackSnapshot(currentStack)],
    },
    stack: cloneStackSnapshot(target),
  };
}

export function redoSmartFilterHistory(
  history: SmartFilterStackHistory,
  currentStack: SmartFilterStack,
): { history: SmartFilterStackHistory; stack: SmartFilterStack | null } {
  if (history.future.length === 0) {
    return { history, stack: null };
  }
  const target = history.future[history.future.length - 1];
  return {
    history: {
      past: [...history.past, cloneStackSnapshot(currentStack)],
      future: history.future.slice(0, -1),
    },
    stack: cloneStackSnapshot(target),
  };
}
