import type {
  HslAdjustmentValues,
  HslColorBandId,
  HslMixerState,
  LevelsChannelId,
  LevelsChannelSpec,
  LevelsState,
} from "./PhotoLevelsHslPanel";

export const PHOTO_LEVELS_HSL_RECIPES_STORAGE_KEY = "shitateya.photoLevelsHslRecipes.v1";
export const PHOTO_LEVELS_HSL_FAVORITES_STORAGE_KEY = "shitateya.photoLevelsHslFavoriteIds.v1";
export const PHOTO_LEVELS_HSL_PACK_FORMAT = "shitateya-photo-levels-hsl-recipes";
export const PHOTO_LEVELS_HSL_PACK_VERSION = 1;
export const MAX_LEVELS_HSL_HISTORY = 40;

const LEVELS_CHANNEL_IDS: readonly LevelsChannelId[] = ["rgb", "r", "g", "b"];
const HSL_BAND_IDS: readonly HslColorBandId[] = [
  "master",
  "red",
  "orange",
  "yellow",
  "green",
  "aqua",
  "blue",
  "purple",
  "magenta",
];

const MIN_INPUT_GAP = 2;
const MIN_GAMMA = 0.1;
const MAX_GAMMA = 9.99;

export interface LevelsHslSnapshot {
  readonly levels: LevelsState;
  readonly hsl: HslMixerState;
}

export interface PhotoLevelsHslRecipe {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly levels: LevelsState;
  readonly hsl: HslMixerState;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PhotoLevelsHslRecipeState {
  readonly recipes: readonly PhotoLevelsHslRecipe[];
  readonly favoriteIds: readonly string[];
}

export type PhotoLevelsHslDuplicateMode = "skip" | "rename" | "overwrite";

export interface LevelsHslHistoryState {
  readonly past: readonly LevelsHslSnapshot[];
  readonly future: readonly LevelsHslSnapshot[];
}

export type SavePhotoLevelsHslRecipeResult =
  | {
      readonly ok: true;
      readonly state: PhotoLevelsHslRecipeState;
      readonly recipe: PhotoLevelsHslRecipe;
    }
  | { readonly ok: false; readonly error: string };

export type ExportPhotoLevelsHslPackResult =
  | { readonly ok: true; readonly json: string; readonly count: number }
  | { readonly ok: false; readonly error: string };

export interface ImportPhotoLevelsHslPackResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly rejected: number;
  readonly state: PhotoLevelsHslRecipeState;
}

let nextRecipeSeq = 1;
let sharedClipboard: LevelsHslSnapshot | null = null;
const clipboardListeners = new Set<() => void>();

function generateRecipeId(): string {
  const seq = nextRecipeSeq;
  nextRecipeSeq += 1;
  return `plh_${Date.now().toString(36)}_${seq}`;
}

export function normalizeLevelsHslRecipeNameKey(name: string): string {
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

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function roundTo(value: number, digits = 2): number {
  const safe = Number.isFinite(value) ? value : 0;
  const factor = 10 ** digits;
  const rounded = Math.round(safe * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function readFinite(raw: unknown, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) ? raw : fallback;
}

export function sanitizeLevelsChannel(raw: unknown): LevelsChannelSpec {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawBlack = Math.round(clamp(readFinite(obj.inputBlack, 0), 0, 255 - MIN_INPUT_GAP));
  const rawWhite = Math.round(clamp(readFinite(obj.inputWhite, 255), MIN_INPUT_GAP, 255));
  const inputBlack = Math.min(rawBlack, rawWhite - MIN_INPUT_GAP);
  const inputWhite = Math.max(rawWhite, inputBlack + MIN_INPUT_GAP);
  const gamma = roundTo(clamp(readFinite(obj.gamma, 1), MIN_GAMMA, MAX_GAMMA), 2);
  const outputBlack = Math.round(clamp(readFinite(obj.outputBlack, 0), 0, 255));
  const outputWhite = Math.round(clamp(readFinite(obj.outputWhite, 255), 0, 255));
  return { inputBlack, gamma, inputWhite, outputBlack, outputWhite };
}

export function sanitizeLevelsState(raw: unknown): LevelsState {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    rgb: sanitizeLevelsChannel(obj.rgb),
    r: sanitizeLevelsChannel(obj.r),
    g: sanitizeLevelsChannel(obj.g),
    b: sanitizeLevelsChannel(obj.b),
  };
}

export function sanitizeHslBand(raw: unknown): HslAdjustmentValues {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    hue: Math.round(clamp(readFinite(obj.hue, 0), -180, 180)),
    saturation: Math.round(clamp(readFinite(obj.saturation, 0), -100, 100)),
    lightness: Math.round(clamp(readFinite(obj.lightness, 0), -100, 100)),
  };
}

export function sanitizeHslMixerState(raw: unknown): HslMixerState {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    master: sanitizeHslBand(obj.master),
    red: sanitizeHslBand(obj.red),
    orange: sanitizeHslBand(obj.orange),
    yellow: sanitizeHslBand(obj.yellow),
    green: sanitizeHslBand(obj.green),
    aqua: sanitizeHslBand(obj.aqua),
    blue: sanitizeHslBand(obj.blue),
    purple: sanitizeHslBand(obj.purple),
    magenta: sanitizeHslBand(obj.magenta),
  };
}

export function cloneLevelsHslSnapshot(snapshot: LevelsHslSnapshot): LevelsHslSnapshot {
  return {
    levels: sanitizeLevelsState(snapshot.levels),
    hsl: sanitizeHslMixerState(snapshot.hsl),
  };
}

export function countLevelsHslDiffItems(a: LevelsHslSnapshot, b: LevelsHslSnapshot): number {
  let diff = 0;
  for (const ch of LEVELS_CHANNEL_IDS) {
    const ca = sanitizeLevelsChannel(a.levels[ch]);
    const cb = sanitizeLevelsChannel(b.levels[ch]);
    if (ca.inputBlack !== cb.inputBlack) diff += 1;
    if (Math.abs(ca.gamma - cb.gamma) >= 0.005) diff += 1;
    if (ca.inputWhite !== cb.inputWhite) diff += 1;
    if (ca.outputBlack !== cb.outputBlack) diff += 1;
    if (ca.outputWhite !== cb.outputWhite) diff += 1;
  }
  for (const band of HSL_BAND_IDS) {
    const ba = sanitizeHslBand(a.hsl[band]);
    const bb = sanitizeHslBand(b.hsl[band]);
    if (ba.hue !== bb.hue) diff += 1;
    if (ba.saturation !== bb.saturation) diff += 1;
    if (ba.lightness !== bb.lightness) diff += 1;
  }
  return diff;
}

export function areLevelsHslSnapshotsEqual(a: LevelsHslSnapshot, b: LevelsHslSnapshot): boolean {
  return countLevelsHslDiffItems(a, b) === 0;
}

// ---------------------------------------------------------------------------
// Custom Recipe Library (Persistent)
// ---------------------------------------------------------------------------

export function createEmptyPhotoLevelsHslRecipeState(): PhotoLevelsHslRecipeState {
  return { recipes: [], favoriteIds: [] };
}

export function countActivePhotoLevelsHslFavorites(state: PhotoLevelsHslRecipeState): number {
  const valid = new Set(state.recipes.map((r) => r.id));
  const seen = new Set<string>();
  let count = 0;
  for (const id of state.favoriteIds) {
    if (valid.has(id) && !seen.has(id)) {
      seen.add(id);
      count += 1;
    }
  }
  return count;
}

function cloneRecipe(recipe: PhotoLevelsHslRecipe): PhotoLevelsHslRecipe {
  return {
    ...recipe,
    levels: sanitizeLevelsState(recipe.levels),
    hsl: sanitizeHslMixerState(recipe.hsl),
  };
}

export function loadPhotoLevelsHslRecipeState(storage?: Storage | null): PhotoLevelsHslRecipeState {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return createEmptyPhotoLevelsHslRecipeState();

  try {
    const rawRecipes = target.getItem(PHOTO_LEVELS_HSL_RECIPES_STORAGE_KEY);
    const parsedRecipes: unknown = rawRecipes ? JSON.parse(rawRecipes) : [];
    const recipes: PhotoLevelsHslRecipe[] = [];
    const seenNames = new Set<string>();
    const seenIds = new Set<string>();
    const now = new Date().toISOString();

    if (Array.isArray(parsedRecipes)) {
      for (const item of parsedRecipes) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const name = typeof rec.name === "string" ? rec.name.trim().slice(0, 64) : "";
        if (!name) continue;
        const key = normalizeLevelsHslRecipeNameKey(name);
        if (seenNames.has(key)) continue;
        if (!rec.levels || typeof rec.levels !== "object") continue;
        if (!rec.hsl || typeof rec.hsl !== "object") continue;

        const rawId = typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim() : "";
        const id = rawId && !seenIds.has(rawId) ? rawId : generateRecipeId();
        seenIds.add(id);
        seenNames.add(key);

        recipes.push({
          id,
          name,
          memo: typeof rec.memo === "string" ? rec.memo.trim().slice(0, 240) : "",
          levels: sanitizeLevelsState(rec.levels),
          hsl: sanitizeHslMixerState(rec.hsl),
          createdAt: typeof rec.createdAt === "string" ? rec.createdAt : now,
          updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : now,
        });
      }
    }

    const rawFavs = target.getItem(PHOTO_LEVELS_HSL_FAVORITES_STORAGE_KEY);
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
    return createEmptyPhotoLevelsHslRecipeState();
  }
}

export function savePhotoLevelsHslRecipeState(
  state: PhotoLevelsHslRecipeState,
  storage?: Storage | null,
): void {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return;
  try {
    const validIds = new Set(state.recipes.map((r) => r.id));
    const cleanFavs = Array.from(new Set(state.favoriteIds.filter((id) => validIds.has(id))));
    target.setItem(PHOTO_LEVELS_HSL_RECIPES_STORAGE_KEY, JSON.stringify(state.recipes));
    target.setItem(PHOTO_LEVELS_HSL_FAVORITES_STORAGE_KEY, JSON.stringify(cleanFavs));
  } catch {
    // Ignore storage quota / privacy mode failures cleanly.
  }
}

export function savePhotoLevelsHslRecipe(
  state: PhotoLevelsHslRecipeState,
  input: {
    name: string;
    memo?: string;
    levels: LevelsState;
    hsl: HslMixerState;
  },
): SavePhotoLevelsHslRecipeResult {
  const name = input.name.trim();
  if (!name) {
    return { ok: false, error: "レシピ名を入力してください" };
  }
  const key = normalizeLevelsHslRecipeNameKey(name);
  if (state.recipes.some((r) => normalizeLevelsHslRecipeNameKey(r.name) === key)) {
    return { ok: false, error: `同じ名前のレシピ「${name}」が既に存在します` };
  }
  const now = new Date().toISOString();
  const recipe: PhotoLevelsHslRecipe = {
    id: generateRecipeId(),
    name: name.slice(0, 64),
    memo: (input.memo ?? "").trim().slice(0, 240),
    levels: sanitizeLevelsState(input.levels),
    hsl: sanitizeHslMixerState(input.hsl),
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

export function deletePhotoLevelsHslRecipe(
  state: PhotoLevelsHslRecipeState,
  recipeId: string,
): PhotoLevelsHslRecipeState {
  const next = state.recipes.filter((r) => r.id !== recipeId);
  if (next.length === state.recipes.length) return state;
  return {
    recipes: next,
    favoriteIds: state.favoriteIds.filter((id) => id !== recipeId),
  };
}

export function togglePhotoLevelsHslFavorite(
  state: PhotoLevelsHslRecipeState,
  recipeId: string,
): PhotoLevelsHslRecipeState {
  if (!state.recipes.some((r) => r.id === recipeId)) return state;
  const exists = state.favoriteIds.includes(recipeId);
  return {
    recipes: state.recipes,
    favoriteIds: exists
      ? state.favoriteIds.filter((id) => id !== recipeId)
      : [...state.favoriteIds, recipeId],
  };
}

export function filterAndSortPhotoLevelsHslRecipes(
  state: PhotoLevelsHslRecipeState,
  query: string,
  favoritesOnly: boolean,
): PhotoLevelsHslRecipe[] {
  const favSet = new Set(state.favoriteIds);
  const q = query.trim().toLocaleLowerCase("ja");
  return state.recipes
    .filter((r) => {
      if (favoritesOnly && !favSet.has(r.id)) return false;
      if (!q) return true;
      return (
        r.name.toLocaleLowerCase("ja").includes(q) || r.memo.toLocaleLowerCase("ja").includes(q)
      );
    })
    .slice()
    .sort((a, b) => {
      const af = favSet.has(a.id) ? 1 : 0;
      const bf = favSet.has(b.id) ? 1 : 0;
      if (af !== bf) return bf - af;
      if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
      return a.name.localeCompare(b.name, "ja");
    });
}

function generateUniqueRecipeName(baseName: string, takenKeys: ReadonlySet<string>): string {
  const clean = baseName.trim().slice(0, 56) || "レシピ";
  let suffix = 2;
  while (takenKeys.has(normalizeLevelsHslRecipeNameKey(`${clean} (${suffix})`))) {
    suffix += 1;
  }
  return `${clean} (${suffix})`;
}

export function exportPhotoLevelsHslPackJson(
  recipes: readonly PhotoLevelsHslRecipe[],
): ExportPhotoLevelsHslPackResult {
  if (recipes.length === 0) {
    return { ok: false, error: "書き出す自作レシピがまだありません" };
  }
  // Explicitly strip internal IDs (plh_*) from exported JSON.
  const payload = {
    format: PHOTO_LEVELS_HSL_PACK_FORMAT,
    version: PHOTO_LEVELS_HSL_PACK_VERSION,
    recipes: recipes.map((r) => ({
      name: r.name,
      memo: r.memo,
      levels: sanitizeLevelsState(r.levels),
      hsl: sanitizeHslMixerState(r.hsl),
    })),
  };
  return {
    ok: true,
    count: recipes.length,
    json: JSON.stringify(payload, null, 2),
  };
}

export function importPhotoLevelsHslPackJson(
  state: PhotoLevelsHslRecipeState,
  rawJson: string,
  duplicateMode: PhotoLevelsHslDuplicateMode,
): ImportPhotoLevelsHslPackResult {
  const fail = (error: string): ImportPhotoLevelsHslPackResult => ({
    ok: false,
    error,
    added: 0,
    overwritten: 0,
    skipped: 0,
    rejected: 0,
    state,
  });

  const trimmed = rawJson.trim();
  if (!trimmed) return fail("取り込む JSON データを入力してください");

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return fail("JSON の形式が正しくありません");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return fail("レシピパックの構造が正しくありません");
  }
  const root = parsed as Record<string, unknown>;
  if (!Array.isArray(root.recipes)) {
    return fail("レシピ一覧が見つかりません");
  }

  const nextRecipes = state.recipes.map(cloneRecipe);
  const idxByName = new Map<string, number>();
  const takenKeys = new Set<string>();
  nextRecipes.forEach((r, i) => {
    const k = normalizeLevelsHslRecipeNameKey(r.name);
    idxByName.set(k, i);
    takenKeys.add(k);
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
    const rec = item as Record<string, unknown>;
    const rawName = typeof rec.name === "string" ? rec.name.trim().slice(0, 64) : "";
    if (
      !rawName ||
      !rec.levels ||
      typeof rec.levels !== "object" ||
      !rec.hsl ||
      typeof rec.hsl !== "object"
    ) {
      rejected += 1;
      continue;
    }
    const levels = sanitizeLevelsState(rec.levels);
    const hsl = sanitizeHslMixerState(rec.hsl);
    const memo = typeof rec.memo === "string" ? rec.memo.trim().slice(0, 240) : "";
    const key = normalizeLevelsHslRecipeNameKey(rawName);
    const existingIdx = idxByName.get(key);

    if (existingIdx !== undefined) {
      if (duplicateMode === "skip") {
        skipped += 1;
        continue;
      }
      if (duplicateMode === "overwrite") {
        const existing = nextRecipes[existingIdx];
        // Preserve existing recipe ID so favorite status remains intact.
        nextRecipes[existingIdx] = { ...existing, memo, levels, hsl, updatedAt: now };
        overwritten += 1;
        continue;
      }
      const uniqueName = generateUniqueRecipeName(rawName, takenKeys);
      const uniqueKey = normalizeLevelsHslRecipeNameKey(uniqueName);
      idxByName.set(uniqueKey, nextRecipes.length);
      takenKeys.add(uniqueKey);
      nextRecipes.push({
        id: generateRecipeId(),
        name: uniqueName,
        memo,
        levels,
        hsl,
        createdAt: now,
        updatedAt: now,
      });
      added += 1;
      continue;
    }

    idxByName.set(key, nextRecipes.length);
    takenKeys.add(key);
    nextRecipes.push({
      id: generateRecipeId(),
      name: rawName,
      memo,
      levels,
      hsl,
      createdAt: now,
      updatedAt: now,
    });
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
// Cross-layer Shared Clipboard (Deep-isolated)
// ---------------------------------------------------------------------------

function notifyClipboardListeners(): void {
  for (const listener of clipboardListeners) listener();
}

export function copyLevelsHslToClipboard(snapshot: LevelsHslSnapshot): void {
  sharedClipboard = cloneLevelsHslSnapshot(snapshot);
  notifyClipboardListeners();
}

export function getLevelsHslClipboard(): LevelsHslSnapshot | null {
  return sharedClipboard ? cloneLevelsHslSnapshot(sharedClipboard) : null;
}

export function hasLevelsHslClipboard(): boolean {
  return sharedClipboard !== null;
}

export function subscribeLevelsHslClipboard(listener: () => void): () => void {
  clipboardListeners.add(listener);
  return () => {
    clipboardListeners.delete(listener);
  };
}

export function clearLevelsHslClipboard(): void {
  sharedClipboard = null;
  notifyClipboardListeners();
}

// ---------------------------------------------------------------------------
// Dedicated Undo / Redo History
// ---------------------------------------------------------------------------

export function createLevelsHslHistory(): LevelsHslHistoryState {
  return { past: [], future: [] };
}

export function recordLevelsHslHistory(
  history: LevelsHslHistoryState,
  prev: LevelsHslSnapshot,
  next: LevelsHslSnapshot,
  maxEntries: number = MAX_LEVELS_HSL_HISTORY,
): LevelsHslHistoryState {
  if (areLevelsHslSnapshotsEqual(prev, next)) return history;
  const nextPast = [...history.past, cloneLevelsHslSnapshot(prev)];
  if (nextPast.length > maxEntries) {
    nextPast.splice(0, nextPast.length - maxEntries);
  }
  return { past: nextPast, future: [] };
}

export function undoLevelsHslHistory(
  history: LevelsHslHistoryState,
  current: LevelsHslSnapshot,
): { history: LevelsHslHistoryState; snapshot: LevelsHslSnapshot | null } {
  if (history.past.length === 0) return { history, snapshot: null };
  const target = history.past[history.past.length - 1];
  return {
    history: {
      past: history.past.slice(0, -1),
      future: [...history.future, cloneLevelsHslSnapshot(current)],
    },
    snapshot: cloneLevelsHslSnapshot(target),
  };
}

export function redoLevelsHslHistory(
  history: LevelsHslHistoryState,
  current: LevelsHslSnapshot,
): { history: LevelsHslHistoryState; snapshot: LevelsHslSnapshot | null } {
  if (history.future.length === 0) return { history, snapshot: null };
  const target = history.future[history.future.length - 1];
  return {
    history: {
      past: [...history.past, cloneLevelsHslSnapshot(current)],
      future: history.future.slice(0, -1),
    },
    snapshot: cloneLevelsHslSnapshot(target),
  };
}
