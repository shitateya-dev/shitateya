import {
  cloneMagicWandConfig,
  MAGIC_WAND_CONTRAST_MAX,
  MAGIC_WAND_CONTRAST_MIN,
  MAGIC_WAND_EXPAND_MAX,
  MAGIC_WAND_EXPAND_MIN,
  MAGIC_WAND_FEATHER_MAX,
  MAGIC_WAND_FEATHER_MIN,
  MAGIC_WAND_PRESETS,
  MAGIC_WAND_TOLERANCE_MAX,
  MAGIC_WAND_TOLERANCE_MIN,
  type MagicWandActionMode,
  type MagicWandConfig,
  type MagicWandSampleMode,
  sanitizeMagicWandConfig,
} from "./magicWandRefineEngine";

export const MAGIC_WAND_RECIPES_STORAGE_KEY = "shitateya.magicWandRecipes.v1";
export const MAGIC_WAND_FAVORITES_STORAGE_KEY = "shitateya.magicWandFavoriteIds.v1";
export const MAGIC_WAND_PACK_FORMAT = "shitateya-magic-wand-recipes";
export const MAGIC_WAND_PACK_VERSION = 1;
export const MAX_MAGIC_WAND_HISTORY = 50;

export const MAGIC_WAND_RESERVED_NAMES: readonly string[] = MAGIC_WAND_PRESETS.map((p) => p.label);

const SAMPLE_MODES: readonly MagicWandSampleMode[] = ["seed_pixel", "color_range"];
const ACTION_MODES: readonly MagicWandActionMode[] = [
  "remove_selected_bg",
  "keep_selected_subject",
];

export interface MagicWandRecipe {
  readonly id: string;
  readonly name: string;
  readonly memo: string;
  readonly config: MagicWandConfig;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MagicWandRecipeState {
  readonly recipes: readonly MagicWandRecipe[];
  readonly favoriteIds: readonly string[];
}

export type MagicWandDuplicateMode = "skip" | "rename" | "overwrite";

export interface MagicWandHistoryState {
  readonly past: readonly MagicWandConfig[];
  readonly future: readonly MagicWandConfig[];
}

export type SaveMagicWandRecipeResult =
  | { readonly ok: true; readonly state: MagicWandRecipeState; readonly recipe: MagicWandRecipe }
  | { readonly ok: false; readonly error: string };

export type ExportMagicWandPackResult =
  | { readonly ok: true; readonly json: string; readonly count: number }
  | { readonly ok: false; readonly error: string };

export interface ImportMagicWandPackResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly added: number;
  readonly overwritten: number;
  readonly skipped: number;
  readonly rejected: number;
  readonly corrected: number;
  readonly state: MagicWandRecipeState;
}

let nextSeq = 1;
let sharedClipboard: MagicWandConfig | null = null;
const clipboardListeners = new Set<() => void>();

function generateId(): string {
  const seq = nextSeq;
  nextSeq += 1;
  return `mwr_${Date.now().toString(36)}_${seq}`;
}

export function normalizeMagicWandNameKey(name: string): string {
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
  const key = normalizeMagicWandNameKey(name);
  return MAGIC_WAND_RESERVED_NAMES.some((r) => normalizeMagicWandNameKey(r) === key);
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

function clamp(
  v: number,
  min: number,
  max: number,
  fallback: number,
): { value: number; fixed: boolean } {
  if (typeof v !== "number" || !Number.isFinite(v)) return { value: fallback, fixed: true };
  if (v < min) return { value: min, fixed: true };
  if (v > max) return { value: max, fixed: true };
  return { value: v, fixed: false };
}

/** 未知入力から切り抜き設定を範囲補正・色/列挙検証して復元し、補正有無も返す。 */
export function sanitizeMagicWandConfigWithStats(raw: unknown): {
  config: MagicWandConfig | null;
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
  const seedX = clamp(obj.seedX as number, 0, 1, 0.02);
  const seedY = clamp(obj.seedY as number, 0, 1, 0.02);
  const tolerance = clamp(
    obj.tolerance as number,
    MAGIC_WAND_TOLERANCE_MIN,
    MAGIC_WAND_TOLERANCE_MAX,
    32,
  );
  const featherPx = clamp(
    obj.featherPx as number,
    MAGIC_WAND_FEATHER_MIN,
    MAGIC_WAND_FEATHER_MAX,
    0,
  );
  const expandContractPx = clamp(
    obj.expandContractPx as number,
    MAGIC_WAND_EXPAND_MIN,
    MAGIC_WAND_EXPAND_MAX,
    0,
  );
  const edgeContrastPct = clamp(
    obj.edgeContrastPct as number,
    MAGIC_WAND_CONTRAST_MIN,
    MAGIC_WAND_CONTRAST_MAX,
    0,
  );
  if (
    seedX.fixed ||
    seedY.fixed ||
    tolerance.fixed ||
    featherPx.fixed ||
    expandContractPx.fixed ||
    edgeContrastPct.fixed
  ) {
    corrected = true;
  }

  let targetColorHex = "#FFFFFF";
  if (
    typeof obj.targetColorHex === "string" &&
    /^#[0-9a-fA-F]{6}$/.test(obj.targetColorHex.trim())
  ) {
    targetColorHex = obj.targetColorHex.trim().toUpperCase();
  } else {
    corrected = true;
  }

  let sampleMode: MagicWandSampleMode = "seed_pixel";
  if (
    typeof obj.sampleMode === "string" &&
    (SAMPLE_MODES as readonly string[]).includes(obj.sampleMode)
  ) {
    sampleMode = obj.sampleMode as MagicWandSampleMode;
  } else {
    corrected = true;
  }

  let actionMode: MagicWandActionMode = "remove_selected_bg";
  if (
    typeof obj.actionMode === "string" &&
    (ACTION_MODES as readonly string[]).includes(obj.actionMode)
  ) {
    actionMode = obj.actionMode as MagicWandActionMode;
  } else {
    corrected = true;
  }

  let contiguous = sampleMode === "seed_pixel";
  if (typeof obj.contiguous === "boolean") contiguous = obj.contiguous;
  else corrected = true;
  let invertMask = false;
  if (typeof obj.invertMask === "boolean") invertMask = obj.invertMask;
  else corrected = true;

  return {
    config: sanitizeMagicWandConfig({
      enabled,
      seedX: Number(seedX.value.toFixed(3)),
      seedY: Number(seedY.value.toFixed(3)),
      targetColorHex,
      sampleMode,
      tolerance: Math.round(tolerance.value),
      contiguous,
      featherPx: Number(featherPx.value.toFixed(1)),
      expandContractPx: Math.round(expandContractPx.value),
      edgeContrastPct: Math.round(edgeContrastPct.value),
      invertMask,
      actionMode,
    }),
    corrected,
  };
}

export function countMagicWandDiffItems(a: MagicWandConfig, b: MagicWandConfig): number {
  const ca = sanitizeMagicWandConfig(a);
  const cb = sanitizeMagicWandConfig(b);
  let diff = 0;
  if (ca.enabled !== cb.enabled) diff += 1;
  if (Math.abs(ca.seedX - cb.seedX) >= 0.001) diff += 1;
  if (Math.abs(ca.seedY - cb.seedY) >= 0.001) diff += 1;
  if (ca.targetColorHex.toUpperCase() !== cb.targetColorHex.toUpperCase()) diff += 1;
  if (ca.sampleMode !== cb.sampleMode) diff += 1;
  if (ca.tolerance !== cb.tolerance) diff += 1;
  if (ca.contiguous !== cb.contiguous) diff += 1;
  if (Math.abs(ca.featherPx - cb.featherPx) >= 0.05) diff += 1;
  if (ca.expandContractPx !== cb.expandContractPx) diff += 1;
  if (ca.edgeContrastPct !== cb.edgeContrastPct) diff += 1;
  if (ca.invertMask !== cb.invertMask) diff += 1;
  if (ca.actionMode !== cb.actionMode) diff += 1;
  return diff;
}

export function areMagicWandConfigsEqual(a: MagicWandConfig, b: MagicWandConfig): boolean {
  return countMagicWandDiffItems(a, b) === 0;
}

// ---------------------------------------------------------------------------
// Custom Recipe Library
// ---------------------------------------------------------------------------

export function createEmptyMagicWandRecipeState(): MagicWandRecipeState {
  return { recipes: [], favoriteIds: [] };
}

export function countActiveMagicWandFavorites(state: MagicWandRecipeState): number {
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

function cloneRecipe(recipe: MagicWandRecipe): MagicWandRecipe {
  return { ...recipe, config: cloneMagicWandConfig(recipe.config) };
}

export function loadMagicWandRecipeState(storage?: Storage | null): MagicWandRecipeState {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return createEmptyMagicWandRecipeState();
  try {
    const rawRecipes = target.getItem(MAGIC_WAND_RECIPES_STORAGE_KEY);
    const parsedRecipes: unknown = rawRecipes ? JSON.parse(rawRecipes) : [];
    const recipes: MagicWandRecipe[] = [];
    const seenNames = new Set<string>();
    const seenIds = new Set<string>();
    const now = new Date().toISOString();

    if (Array.isArray(parsedRecipes)) {
      for (const item of parsedRecipes) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const name = cleanText(rec.name, 64);
        if (!name || isReservedName(name)) continue;
        const key = normalizeMagicWandNameKey(name);
        if (seenNames.has(key)) continue;
        const { config } = sanitizeMagicWandConfigWithStats(rec.config);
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

    const rawFavs = target.getItem(MAGIC_WAND_FAVORITES_STORAGE_KEY);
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
    return createEmptyMagicWandRecipeState();
  }
}

export function saveMagicWandRecipeState(
  state: MagicWandRecipeState,
  storage?: Storage | null,
): void {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return;
  try {
    const validIds = new Set(state.recipes.map((r) => r.id));
    const cleanFavs = Array.from(new Set(state.favoriteIds.filter((id) => validIds.has(id))));
    target.setItem(MAGIC_WAND_RECIPES_STORAGE_KEY, JSON.stringify(state.recipes));
    target.setItem(MAGIC_WAND_FAVORITES_STORAGE_KEY, JSON.stringify(cleanFavs));
  } catch {
    // Ignore storage quota / privacy failures cleanly.
  }
}

export function saveMagicWandRecipe(
  state: MagicWandRecipeState,
  input: { name: string; memo?: string; config: MagicWandConfig },
): SaveMagicWandRecipeResult {
  const name = cleanText(input.name, 64);
  if (!name) return { ok: false, error: "レシピ名を入力してください" };
  if (isReservedName(name)) {
    return { ok: false, error: `「${name}」は標準プリセット名のため使えません` };
  }
  const key = normalizeMagicWandNameKey(name);
  if (state.recipes.some((r) => normalizeMagicWandNameKey(r.name) === key)) {
    return { ok: false, error: `同じ名前のレシピ「${name}」が既に存在します` };
  }
  const now = new Date().toISOString();
  const recipe: MagicWandRecipe = {
    id: generateId(),
    name,
    memo: cleanText(input.memo, 240),
    config: sanitizeMagicWandConfig(cloneMagicWandConfig(input.config)),
    createdAt: now,
    updatedAt: now,
  };
  return {
    ok: true,
    recipe: cloneRecipe(recipe),
    state: { recipes: [recipe, ...state.recipes], favoriteIds: state.favoriteIds },
  };
}

export function deleteMagicWandRecipe(
  state: MagicWandRecipeState,
  recipeId: string,
): MagicWandRecipeState {
  const next = state.recipes.filter((r) => r.id !== recipeId);
  if (next.length === state.recipes.length) return state;
  return { recipes: next, favoriteIds: state.favoriteIds.filter((id) => id !== recipeId) };
}

export function toggleMagicWandFavorite(
  state: MagicWandRecipeState,
  recipeId: string,
): MagicWandRecipeState {
  if (!state.recipes.some((r) => r.id === recipeId)) return state;
  const exists = state.favoriteIds.includes(recipeId);
  return {
    recipes: state.recipes,
    favoriteIds: exists
      ? state.favoriteIds.filter((id) => id !== recipeId)
      : [...state.favoriteIds, recipeId],
  };
}

export function filterAndSortMagicWandRecipes(
  state: MagicWandRecipeState,
  query: string,
  favoritesOnly: boolean,
): MagicWandRecipe[] {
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
  while (takenKeys.has(normalizeMagicWandNameKey(`${clean} (${suffix})`))) suffix += 1;
  return `${clean} (${suffix})`;
}

// ---------------------------------------------------------------------------
// JSON Pack Export / Import (No internal IDs)
// ---------------------------------------------------------------------------

export function exportMagicWandPackJson(
  recipes: readonly MagicWandRecipe[],
): ExportMagicWandPackResult {
  if (recipes.length === 0) {
    return { ok: false, error: "書き出す自作レシピがまだありません" };
  }
  const payload = {
    format: MAGIC_WAND_PACK_FORMAT,
    version: MAGIC_WAND_PACK_VERSION,
    recipes: recipes.map((r) => ({
      name: r.name,
      memo: r.memo,
      config: sanitizeMagicWandConfig(r.config),
    })),
  };
  return { ok: true, count: recipes.length, json: JSON.stringify(payload, null, 2) };
}

export function importMagicWandPackJson(
  state: MagicWandRecipeState,
  rawJson: string,
  duplicateMode: MagicWandDuplicateMode,
): ImportMagicWandPackResult {
  const fail = (error: string): ImportMagicWandPackResult => ({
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
    const k = normalizeMagicWandNameKey(r.name);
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
    const san = sanitizeMagicWandConfigWithStats(rec.config);
    if (!san.config) {
      rejected += 1;
      continue;
    }
    if (san.corrected) corrected += 1;
    const memo = cleanText(rec.memo, 240);
    const key = normalizeMagicWandNameKey(rawName);
    const existingIdx = idxByName.get(key);

    if (existingIdx !== undefined) {
      if (duplicateMode === "skip") {
        skipped += 1;
        continue;
      }
      if (duplicateMode === "overwrite") {
        // Keep existing ID to preserve favorite state.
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
      const uniqueKey = normalizeMagicWandNameKey(uniqueName);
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

export function copyMagicWandToClipboard(config: MagicWandConfig): void {
  sharedClipboard = sanitizeMagicWandConfig(cloneMagicWandConfig(config));
  notifyClipboard();
}

export function getMagicWandClipboard(): MagicWandConfig | null {
  return sharedClipboard ? sanitizeMagicWandConfig(cloneMagicWandConfig(sharedClipboard)) : null;
}

export function hasMagicWandClipboard(): boolean {
  return sharedClipboard !== null;
}

export function subscribeMagicWandClipboard(listener: () => void): () => void {
  clipboardListeners.add(listener);
  return () => {
    clipboardListeners.delete(listener);
  };
}

export function clearMagicWandClipboard(): void {
  sharedClipboard = null;
  notifyClipboard();
}

// ---------------------------------------------------------------------------
// Dedicated Undo / Redo History
// ---------------------------------------------------------------------------

export function createMagicWandHistory(): MagicWandHistoryState {
  return { past: [], future: [] };
}

export function recordMagicWandHistory(
  history: MagicWandHistoryState,
  prev: MagicWandConfig,
  next: MagicWandConfig,
  maxEntries: number = MAX_MAGIC_WAND_HISTORY,
): MagicWandHistoryState {
  if (areMagicWandConfigsEqual(prev, next)) return history;
  const nextPast = [...history.past, sanitizeMagicWandConfig(cloneMagicWandConfig(prev))];
  if (nextPast.length > maxEntries) nextPast.splice(0, nextPast.length - maxEntries);
  return { past: nextPast, future: [] };
}

export function undoMagicWandHistory(
  history: MagicWandHistoryState,
  current: MagicWandConfig,
): { history: MagicWandHistoryState; config: MagicWandConfig | null } {
  if (history.past.length === 0) return { history, config: null };
  const target = history.past[history.past.length - 1];
  return {
    history: {
      past: history.past.slice(0, -1),
      future: [...history.future, sanitizeMagicWandConfig(cloneMagicWandConfig(current))],
    },
    config: sanitizeMagicWandConfig(cloneMagicWandConfig(target)),
  };
}

export function redoMagicWandHistory(
  history: MagicWandHistoryState,
  current: MagicWandConfig,
): { history: MagicWandHistoryState; config: MagicWandConfig | null } {
  if (history.future.length === 0) return { history, config: null };
  const target = history.future[history.future.length - 1];
  return {
    history: {
      past: [...history.past, sanitizeMagicWandConfig(cloneMagicWandConfig(current))],
      future: history.future.slice(0, -1),
    },
    config: sanitizeMagicWandConfig(cloneMagicWandConfig(target)),
  };
}
