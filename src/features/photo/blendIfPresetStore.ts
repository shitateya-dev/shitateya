import {
  BLEND_IF_PRESETS,
  type BlendIfChannel,
  type BlendIfConfig,
  type BlendIfRange,
  cloneBlendIfConfig,
  createDefaultBlendIfRange,
  normalizeBlendIfConfig,
} from "./blendIfEngine";

export const BLEND_IF_RECIPES_STORAGE_KEY = "shitateya.blendIfRecipes.v1";
export const BLEND_IF_FAVORITES_STORAGE_KEY = "shitateya.blendIfFavoriteIds.v1";
export const BLEND_IF_PACK_FORMAT = "shitateya-blend-if-recipes";
export const BLEND_IF_PACK_VERSION = 1;
export const MAX_BLEND_IF_HISTORY = 50;

export const BLEND_IF_RESERVED_NAMES: readonly string[] = BLEND_IF_PRESETS.map((p) => p.label);

const VALID_CHANNELS: readonly BlendIfChannel[] = ["gray", "red", "green", "blue"];

export interface BlendIfRecipe {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly config: BlendIfConfig;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BlendIfRecipeState {
  readonly recipes: readonly BlendIfRecipe[];
  readonly favoriteIds: readonly string[];
}

export type BlendIfDuplicateMode = "skip" | "rename" | "overwrite";

export interface BlendIfHistoryState {
  readonly past: readonly BlendIfConfig[];
  readonly future: readonly BlendIfConfig[];
}

export type SaveBlendIfRecipeResult =
  | { readonly ok: true; readonly state: BlendIfRecipeState; readonly recipe: BlendIfRecipe }
  | { readonly ok: false; readonly error: string };

export type ExportBlendIfPackResult =
  | { readonly ok: true; readonly json: string; readonly count: number }
  | { readonly ok: false; readonly error: string };

export interface ImportBlendIfPackResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly rejected: number;
  readonly corrected: number;
  readonly state: BlendIfRecipeState;
}

let nextSeq = 1;
let sharedClipboard: BlendIfConfig | null = null;
const clipboardListeners = new Set<() => void>();

function generateId(): string {
  const seq = nextSeq;
  nextSeq += 1;
  return `bir_${Date.now().toString(36)}_${seq}`;
}

export function normalizeBlendIfNameKey(name: string): string {
  return name.trim().toLocaleLowerCase("ja");
}

function cleanText(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") return "";
  let out = "";
  for (const ch of raw) {
    const code = ch.charCodeAt(0);
    if (code < 0x20 || code === 0x7f) continue;
    out += ch;
  }
  return out.trim().slice(0, maxLength);
}

function isReservedName(name: string): boolean {
  const key = normalizeBlendIfNameKey(name);
  return BLEND_IF_RESERVED_NAMES.some((r) => normalizeBlendIfNameKey(r) === key);
}

function getDefaultStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) return window.localStorage;
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function sanitizeStop(raw: unknown, fallback: number): { value: number; fixed: boolean } {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return { value: fallback, fixed: true };
  const rounded = Math.round(raw);
  if (rounded < 0) return { value: 0, fixed: true };
  if (rounded > 255) return { value: 255, fixed: true };
  return { value: rounded, fixed: rounded !== raw };
}

function sanitizeRangeWithStats(raw: unknown): { range: BlendIfRange; corrected: boolean } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { range: createDefaultBlendIfRange(), corrected: true };
  }
  const obj = raw as Record<string, unknown>;
  const bc = sanitizeStop(obj.blackClip, 0);
  const bf = sanitizeStop(obj.blackFeather, bc.value);
  const wf = sanitizeStop(obj.whiteFeather, 255);
  const wc = sanitizeStop(obj.whiteClip, 255);
  let corrected = bc.fixed || bf.fixed || wf.fixed || wc.fixed;

  const blackClip = bc.value;
  const blackFeather = Math.max(blackClip, bf.value);
  if (blackFeather !== bf.value) corrected = true;
  const whiteClip = Math.max(blackFeather, wc.value);
  if (whiteClip !== wc.value) corrected = true;
  const whiteFeather = Math.max(blackFeather, Math.min(whiteClip, wf.value));
  if (whiteFeather !== wf.value) corrected = true;

  return {
    range: { blackClip, blackFeather, whiteFeather, whiteClip },
    corrected,
  };
}

/** 未知入力から輝度ブレンド条件を範囲・単調順序補正・列挙検証して復元し、補正有無も返す。 */
export function sanitizeBlendIfConfigWithStats(raw: unknown): {
  config: BlendIfConfig | null;
  corrected: boolean;
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { config: null, corrected: false };
  }
  const obj = raw as Record<string, unknown>;
  let corrected = false;

  let enabled = true;
  if (typeof obj.enabled === "boolean") enabled = obj.enabled;
  else corrected = true;

  let channel: BlendIfChannel = "gray";
  if (
    typeof obj.channel === "string" &&
    (VALID_CHANNELS as readonly string[]).includes(obj.channel)
  ) {
    channel = obj.channel as BlendIfChannel;
  } else {
    corrected = true;
  }

  const thisRes = sanitizeRangeWithStats(obj.thisLayer);
  const underRes = sanitizeRangeWithStats(obj.underlyingLayer);
  if (thisRes.corrected || underRes.corrected) corrected = true;

  return {
    config: normalizeBlendIfConfig({
      enabled,
      channel,
      thisLayer: thisRes.range,
      underlyingLayer: underRes.range,
    }),
    corrected,
  };
}

export function countBlendIfDiffItems(a: BlendIfConfig, b: BlendIfConfig): number {
  const ca = normalizeBlendIfConfig(a);
  const cb = normalizeBlendIfConfig(b);
  let diff = 0;
  if (ca.enabled !== cb.enabled) diff += 1;
  if (ca.channel !== cb.channel) diff += 1;
  for (const key of ["blackClip", "blackFeather", "whiteFeather", "whiteClip"] as const) {
    if (ca.thisLayer[key] !== cb.thisLayer[key]) diff += 1;
    if (ca.underlyingLayer[key] !== cb.underlyingLayer[key]) diff += 1;
  }
  return diff;
}

export function areBlendIfConfigsEqual(a: BlendIfConfig, b: BlendIfConfig): boolean {
  return countBlendIfDiffItems(a, b) === 0;
}

// ---------------------------------------------------------------------------
// Custom Recipe Library
// ---------------------------------------------------------------------------

export function createEmptyBlendIfRecipeState(): BlendIfRecipeState {
  return { recipes: [], favoriteIds: [] };
}

export function countActiveBlendIfFavorites(state: BlendIfRecipeState): number {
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

function cloneRecipe(recipe: BlendIfRecipe): BlendIfRecipe {
  return { ...recipe, config: cloneBlendIfConfig(recipe.config) };
}

export function loadBlendIfRecipeState(storage?: Storage | null): BlendIfRecipeState {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return createEmptyBlendIfRecipeState();
  try {
    const rawRecipes = target.getItem(BLEND_IF_RECIPES_STORAGE_KEY);
    const parsedRecipes: unknown = rawRecipes ? JSON.parse(rawRecipes) : [];
    const recipes: BlendIfRecipe[] = [];
    const seenNames = new Set<string>();
    const seenIds = new Set<string>();
    const now = new Date().toISOString();

    if (Array.isArray(parsedRecipes)) {
      for (const item of parsedRecipes) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const name = cleanText(rec.name, 64);
        if (!name || isReservedName(name)) continue;
        const key = normalizeBlendIfNameKey(name);
        if (seenNames.has(key)) continue;
        const { config } = sanitizeBlendIfConfigWithStats(rec.config);
        if (!config) continue;
        const rawId = typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim() : "";
        const id = rawId && !seenIds.has(rawId) ? rawId : generateId();
        seenIds.add(id);
        seenNames.add(key);
        recipes.push({
          id,
          name,
          memo: cleanText(rec.memo, 240),
          config,
          createdAt: typeof rec.createdAt === "string" ? rec.createdAt : now,
          updatedAt: typeof rec.updatedAt === "string" ? rec.updatedAt : now,
        });
      }
    }

    const rawFavs = target.getItem(BLEND_IF_FAVORITES_STORAGE_KEY);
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
    return createEmptyBlendIfRecipeState();
  }
}

export function saveBlendIfRecipeState(state: BlendIfRecipeState, storage?: Storage | null): void {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return;
  try {
    const validIds = new Set(state.recipes.map((r) => r.id));
    const cleanFavs = Array.from(new Set(state.favoriteIds.filter((id) => validIds.has(id))));
    target.setItem(BLEND_IF_RECIPES_STORAGE_KEY, JSON.stringify(state.recipes));
    target.setItem(BLEND_IF_FAVORITES_STORAGE_KEY, JSON.stringify(cleanFavs));
  } catch {
    // Ignore storage quota / privacy failures cleanly.
  }
}

export function saveBlendIfRecipe(
  state: BlendIfRecipeState,
  input: { name: string; memo?: string; config: BlendIfConfig },
): SaveBlendIfRecipeResult {
  const name = cleanText(input.name, 64);
  if (!name) return { ok: false, error: "レシピ名を入力してください" };
  if (isReservedName(name)) {
    return { ok: false, error: `「${name}」は標準プリセット名のため使えません` };
  }
  const key = normalizeBlendIfNameKey(name);
  if (state.recipes.some((r) => normalizeBlendIfNameKey(r.name) === key)) {
    return { ok: false, error: `同じ名前のレシピ「${name}」が既に存在します` };
  }
  const now = new Date().toISOString();
  const recipe: BlendIfRecipe = {
    id: generateId(),
    name,
    memo: cleanText(input.memo, 240),
    config: normalizeBlendIfConfig(cloneBlendIfConfig(input.config)),
    createdAt: now,
    updatedAt: now,
  };
  return {
    ok: true,
    recipe: cloneRecipe(recipe),
    state: { recipes: [recipe, ...state.recipes], favoriteIds: state.favoriteIds },
  };
}

export function deleteBlendIfRecipe(
  state: BlendIfRecipeState,
  recipeId: string,
): BlendIfRecipeState {
  const next = state.recipes.filter((r) => r.id !== recipeId);
  if (next.length === state.recipes.length) return state;
  return { recipes: next, favoriteIds: state.favoriteIds.filter((id) => id !== recipeId) };
}

export function toggleBlendIfFavorite(
  state: BlendIfRecipeState,
  recipeId: string,
): BlendIfRecipeState {
  if (!state.recipes.some((r) => r.id === recipeId)) return state;
  const exists = state.favoriteIds.includes(recipeId);
  return {
    recipes: state.recipes,
    favoriteIds: exists
      ? state.favoriteIds.filter((id) => id !== recipeId)
      : [...state.favoriteIds, recipeId],
  };
}

export function filterAndSortBlendIfRecipes(
  state: BlendIfRecipeState,
  query: string,
  favoritesOnly: boolean,
): BlendIfRecipe[] {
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

function generateUniqueName(baseName: string, takenKeys: ReadonlySet<string>): string {
  const clean = baseName.trim().slice(0, 56) || "レシピ";
  let suffix = 2;
  while (takenKeys.has(normalizeBlendIfNameKey(`${clean} (${suffix})`))) suffix += 1;
  return `${clean} (${suffix})`;
}

// ---------------------------------------------------------------------------
// JSON Pack Export / Import (No internal IDs)
// ---------------------------------------------------------------------------

export function exportBlendIfPackJson(recipes: readonly BlendIfRecipe[]): ExportBlendIfPackResult {
  if (recipes.length === 0) {
    return { ok: false, error: "書き出す自作レシピがまだありません" };
  }
  const payload = {
    format: BLEND_IF_PACK_FORMAT,
    version: BLEND_IF_PACK_VERSION,
    recipes: recipes.map((r) => ({
      name: r.name,
      memo: r.memo,
      config: normalizeBlendIfConfig(r.config),
    })),
  };
  return { ok: true, count: recipes.length, json: JSON.stringify(payload, null, 2) };
}

export function importBlendIfPackJson(
  state: BlendIfRecipeState,
  rawJson: string,
  duplicateMode: BlendIfDuplicateMode,
): ImportBlendIfPackResult {
  const fail = (error: string): ImportBlendIfPackResult => ({
    ok: false,
    error,
    added: 0,
    overwritten: 0,
    skipped: 0,
    rejected: 0,
    corrected: 0,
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
  if (!Array.isArray(root.recipes)) return fail("レシピ一覧が見つかりません");

  const nextRecipes = state.recipes.map(cloneRecipe);
  const idxByName = new Map<string, number>();
  const takenKeys = new Set<string>();
  nextRecipes.forEach((r, i) => {
    const k = normalizeBlendIfNameKey(r.name);
    idxByName.set(k, i);
    takenKeys.add(k);
  });

  let added = 0;
  let overwritten = 0;
  let skipped = 0;
  let rejected = 0;
  let corrected = 0;
  const now = new Date().toISOString();

  for (const item of root.recipes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      rejected += 1;
      continue;
    }
    const rec = item as Record<string, unknown>;
    const rawName = cleanText(rec.name, 64);
    if (!rawName || isReservedName(rawName)) {
      rejected += 1;
      continue;
    }
    const san = sanitizeBlendIfConfigWithStats(rec.config);
    if (!san.config) {
      rejected += 1;
      continue;
    }
    if (san.corrected) corrected += 1;
    const memo = cleanText(rec.memo, 240);
    const key = normalizeBlendIfNameKey(rawName);
    const existingIdx = idxByName.get(key);

    if (existingIdx !== undefined) {
      if (duplicateMode === "skip") {
        skipped += 1;
        continue;
      }
      if (duplicateMode === "overwrite") {
        nextRecipes[existingIdx] = {
          ...nextRecipes[existingIdx],
          memo,
          config: san.config,
          updatedAt: now,
        };
        overwritten += 1;
        continue;
      }
      const uniqueName = generateUniqueName(rawName, takenKeys);
      const uniqueKey = normalizeBlendIfNameKey(uniqueName);
      idxByName.set(uniqueKey, nextRecipes.length);
      takenKeys.add(uniqueKey);
      nextRecipes.push({
        id: generateId(),
        name: uniqueName,
        memo,
        config: san.config,
        createdAt: now,
        updatedAt: now,
      });
      added += 1;
      continue;
    }

    idxByName.set(key, nextRecipes.length);
    takenKeys.add(key);
    nextRecipes.push({
      id: generateId(),
      name: rawName,
      memo,
      config: san.config,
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
    corrected,
    state: { recipes: nextRecipes, favoriteIds: state.favoriteIds },
  };
}

// ---------------------------------------------------------------------------
// Cross-layer Shared Clipboard
// ---------------------------------------------------------------------------

function notifyClipboard(): void {
  for (const listener of clipboardListeners) listener();
}

export function copyBlendIfToClipboard(config: BlendIfConfig): void {
  sharedClipboard = normalizeBlendIfConfig(cloneBlendIfConfig(config));
  notifyClipboard();
}

export function getBlendIfClipboard(): BlendIfConfig | null {
  return sharedClipboard ? normalizeBlendIfConfig(cloneBlendIfConfig(sharedClipboard)) : null;
}

export function hasBlendIfClipboard(): boolean {
  return sharedClipboard !== null;
}

export function subscribeBlendIfClipboard(listener: () => void): () => void {
  clipboardListeners.add(listener);
  return () => {
    clipboardListeners.delete(listener);
  };
}

export function clearBlendIfClipboard(): void {
  sharedClipboard = null;
  notifyClipboard();
}

// ---------------------------------------------------------------------------
// Dedicated Undo / Redo History
// ---------------------------------------------------------------------------

export function createBlendIfHistory(): BlendIfHistoryState {
  return { past: [], future: [] };
}

export function recordBlendIfHistory(
  history: BlendIfHistoryState,
  prev: BlendIfConfig,
  next: BlendIfConfig,
  maxEntries: number = MAX_BLEND_IF_HISTORY,
): BlendIfHistoryState {
  if (areBlendIfConfigsEqual(prev, next)) return history;
  const nextPast = [...history.past, normalizeBlendIfConfig(cloneBlendIfConfig(prev))];
  if (nextPast.length > maxEntries) nextPast.splice(0, nextPast.length - maxEntries);
  return { past: nextPast, future: [] };
}

export function undoBlendIfHistory(
  history: BlendIfHistoryState,
  current: BlendIfConfig,
): { history: BlendIfHistoryState; config: BlendIfConfig | null } {
  if (history.past.length === 0) return { history, config: null };
  const target = history.past[history.past.length - 1];
  return {
    history: {
      past: history.past.slice(0, -1),
      future: [...history.future, normalizeBlendIfConfig(cloneBlendIfConfig(current))],
    },
    config: normalizeBlendIfConfig(cloneBlendIfConfig(target)),
  };
}

export function redoBlendIfHistory(
  history: BlendIfHistoryState,
  current: BlendIfConfig,
): { history: BlendIfHistoryState; config: BlendIfConfig | null } {
  if (history.future.length === 0) return { history, config: null };
  const target = history.future[history.future.length - 1];
  return {
    history: {
      past: [...history.past, normalizeBlendIfConfig(cloneBlendIfConfig(current))],
      future: history.future.slice(0, -1),
    },
    config: normalizeBlendIfConfig(cloneBlendIfConfig(target)),
  };
}
