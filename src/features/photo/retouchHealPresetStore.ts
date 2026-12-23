/**
 * Pure-TypeScript preset, clipboard, A/B snapshot, bidirectional history, and
 * JSON pack share store for the Spot Healing Brush & Clone Stamp retouch panel.
 *
 * Zero React or DOM-rendering dependencies; all storage accesses are guarded
 * for SSR and corrupted-payload recovery.
 */

import {
  type LayerRetouchHealState,
  RETOUCH_BLEND_STRENGTH_MAX,
  RETOUCH_BLEND_STRENGTH_MIN,
  RETOUCH_DEFAULT_BLEND_STRENGTH,
  RETOUCH_DEFAULT_HARDNESS,
  RETOUCH_DEFAULT_OPACITY,
  RETOUCH_DEFAULT_RADIUS_PX,
  RETOUCH_HARDNESS_MAX,
  RETOUCH_HARDNESS_MIN,
  RETOUCH_OPACITY_MAX,
  RETOUCH_OPACITY_MIN,
  RETOUCH_RADIUS_PX_MAX,
  RETOUCH_RADIUS_PX_MIN,
  type RetouchMode,
} from "./retouchHealEngine";

export const RETOUCH_HEAL_PRESETS_STORAGE_KEY = "shitateya.retouch-heal-presets.v1";
export const RETOUCH_HEAL_CLIPBOARD_STORAGE_KEY = "shitateya.retouch-heal-clipboard.v1";
export const RETOUCH_HEAL_PACK_FORMAT = "shitateya.retouch-heal-pack";
export const RETOUCH_HEAL_PACK_VERSION = 1;
export const RETOUCH_HEAL_HISTORY_LIMIT = 50;

export type RetouchHealImportConflictPolicy = "skip" | "overwrite" | "rename";

export const RETOUCH_MODE_LABELS: Readonly<Record<RetouchMode, string>> = {
  spot_heal: "スポット修復",
  clone_stamp: "コピースタンプ",
};

export interface RetouchHealBrushRecipeParams {
  readonly activeMode: RetouchMode;
  readonly radiusPx: number;
  readonly hardness: number;
  readonly opacity: number;
  readonly blendStrength: number;
  readonly aligned: boolean;
}

export interface RetouchHealBrushRecipe {
  readonly id: string;
  readonly label: string;
  readonly memo: string;
  readonly params: RetouchHealBrushRecipeParams;
  readonly isBuiltIn: boolean;
  readonly favorite: boolean;
  readonly updatedAt: number;
}

export interface RetouchHealPresetStoreState {
  readonly customRecipes: readonly RetouchHealBrushRecipe[];
  readonly favoriteIds: readonly string[];
  readonly warning: string | null;
}

export interface RetouchHealHistoryState {
  readonly past: readonly RetouchHealBrushRecipeParams[];
  readonly future: readonly RetouchHealBrushRecipeParams[];
}

export interface RetouchHealPackRecipeItem {
  readonly name: string;
  readonly memo: string;
  readonly activeMode: RetouchMode;
  readonly radiusPx: number;
  readonly hardness: number;
  readonly opacity: number;
  readonly blendStrength: number;
  readonly aligned: boolean;
  readonly favorite: boolean;
}

export interface RetouchHealPackDocument {
  readonly format: typeof RETOUCH_HEAL_PACK_FORMAT;
  readonly version: typeof RETOUCH_HEAL_PACK_VERSION;
  readonly recipes: readonly RetouchHealPackRecipeItem[];
}

export type SaveRetouchRecipeResult =
  | {
      readonly ok: true;
      readonly state: RetouchHealPresetStoreState;
      readonly recipe: RetouchHealBrushRecipe;
    }
  | { readonly ok: false; readonly error: string };

export type DeleteRetouchRecipeResult =
  | { readonly ok: true; readonly state: RetouchHealPresetStoreState }
  | { readonly ok: false; readonly error: string };

export type ExportRetouchPackResult =
  | { readonly ok: true; readonly json: string; readonly count: number }
  | { readonly ok: false; readonly error: string };

export type ImportRetouchPackResult =
  | {
      readonly ok: true;
      readonly state: RetouchHealPresetStoreState;
      readonly addedCount: number;
      readonly overwrittenCount: number;
      readonly renamedCount: number;
      readonly skippedCount: number;
      readonly protectedCount: number;
      readonly sanitizedCount: number;
      readonly summary: string;
    }
  | { readonly ok: false; readonly error: string };

const MAX_LABEL_LENGTH = 40;
const MAX_MEMO_LENGTH = 120;
const MAX_CUSTOM_RECIPES = 100;
const MAX_PACK_RECIPES = 100;

const BUILTIN_SEED: readonly Omit<RetouchHealBrushRecipe, "favorite">[] = [
  {
    id: "builtin-dust-clean",
    label: "ゴミ・ほこり除去",
    memo: "センサーゴミや小さな写り込みを素早く消す定番設定",
    params: {
      activeMode: "spot_heal",
      radiusPx: 14,
      hardness: 75,
      opacity: 100,
      blendStrength: 90,
      aligned: true,
    },
    isBuiltIn: true,
    updatedAt: 0,
  },
  {
    id: "builtin-skin-smooth",
    label: "肌なめらか修復",
    memo: "質感を残しながら肌トラブルを自然になじませる設定",
    params: {
      activeMode: "spot_heal",
      radiusPx: 30,
      hardness: 30,
      opacity: 72,
      blendStrength: 78,
      aligned: true,
    },
    isBuiltIn: true,
    updatedAt: 0,
  },
  {
    id: "builtin-texture-clone",
    label: "質感コピー標準",
    memo: "布や背景の質感を基準点連動で自然に複製する設定",
    params: {
      activeMode: "clone_stamp",
      radiusPx: 34,
      hardness: 45,
      opacity: 90,
      blendStrength: 85,
      aligned: true,
    },
    isBuiltIn: true,
    updatedAt: 0,
  },
  {
    id: "builtin-edge-clone",
    label: "輪郭クローン精密",
    memo: "線や輪郭付近のパーツを固定基準点で精密に写す設定",
    params: {
      activeMode: "clone_stamp",
      radiusPx: 16,
      hardness: 82,
      opacity: 100,
      blendStrength: 85,
      aligned: false,
    },
    isBuiltIn: true,
    updatedAt: 0,
  },
];

function isRetouchModeValue(value: unknown): value is RetouchMode {
  return value === "spot_heal" || value === "clone_stamp";
}

function stripControlChars(value: string): string {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += value[i];
    }
  }
  return out;
}

function sanitizeText(value: unknown, maxLength: number): { text: string; changed: boolean } {
  if (typeof value !== "string") return { text: "", changed: true };
  const stripped = stripControlChars(value).trim();
  const truncated = stripped.slice(0, maxLength);
  return { text: truncated, changed: truncated !== value.trim() };
}

function clampRounded(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): { value: number; sanitized: boolean } {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { value: fallback, sanitized: true };
  }
  const rounded = Math.round(value);
  if (rounded < min) return { value: min, sanitized: true };
  if (rounded > max) return { value: max, sanitized: true };
  return { value: rounded, sanitized: rounded !== value };
}

export function extractRetouchHealParams(
  state: Pick<
    LayerRetouchHealState,
    "activeMode" | "radiusPx" | "hardness" | "opacity" | "blendStrength" | "aligned"
  >,
): RetouchHealBrushRecipeParams {
  return {
    activeMode: state.activeMode,
    radiusPx: Math.round(state.radiusPx),
    hardness: Math.round(state.hardness),
    opacity: Math.round(state.opacity),
    blendStrength: Math.round(state.blendStrength),
    aligned: Boolean(state.aligned),
  };
}

export function sanitizeRetouchHealParams(raw: unknown): {
  params: RetouchHealBrushRecipeParams;
  sanitized: boolean;
} {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const modeOk = isRetouchModeValue(rec.activeMode);
  const radius = clampRounded(
    rec.radiusPx,
    RETOUCH_RADIUS_PX_MIN,
    RETOUCH_RADIUS_PX_MAX,
    RETOUCH_DEFAULT_RADIUS_PX,
  );
  const hardness = clampRounded(
    rec.hardness,
    RETOUCH_HARDNESS_MIN,
    RETOUCH_HARDNESS_MAX,
    RETOUCH_DEFAULT_HARDNESS,
  );
  const opacity = clampRounded(
    rec.opacity,
    RETOUCH_OPACITY_MIN,
    RETOUCH_OPACITY_MAX,
    RETOUCH_DEFAULT_OPACITY,
  );
  const blendStrength = clampRounded(
    rec.blendStrength,
    RETOUCH_BLEND_STRENGTH_MIN,
    RETOUCH_BLEND_STRENGTH_MAX,
    RETOUCH_DEFAULT_BLEND_STRENGTH,
  );
  const alignedOk = typeof rec.aligned === "boolean";
  return {
    params: {
      activeMode: isRetouchModeValue(rec.activeMode) ? rec.activeMode : "spot_heal",
      radiusPx: radius.value,
      hardness: hardness.value,
      opacity: opacity.value,
      blendStrength: blendStrength.value,
      aligned: alignedOk ? (rec.aligned as boolean) : true,
    },
    sanitized:
      !modeOk ||
      radius.sanitized ||
      hardness.sanitized ||
      opacity.sanitized ||
      blendStrength.sanitized ||
      !alignedOk,
  };
}

export function areRetouchHealParamsEqual(
  a: RetouchHealBrushRecipeParams | null | undefined,
  b: RetouchHealBrushRecipeParams | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    a.activeMode === b.activeMode &&
    Math.round(a.radiusPx) === Math.round(b.radiusPx) &&
    Math.round(a.hardness) === Math.round(b.hardness) &&
    Math.round(a.opacity) === Math.round(b.opacity) &&
    Math.round(a.blendStrength) === Math.round(b.blendStrength) &&
    Boolean(a.aligned) === Boolean(b.aligned)
  );
}

export function countRetouchHealDiffs(
  a: RetouchHealBrushRecipeParams | null | undefined,
  b: RetouchHealBrushRecipeParams | null | undefined,
): number {
  if (!a || !b) return 0;
  let count = 0;
  if (a.activeMode !== b.activeMode) count += 1;
  if (Math.round(a.radiusPx) !== Math.round(b.radiusPx)) count += 1;
  if (Math.round(a.hardness) !== Math.round(b.hardness)) count += 1;
  if (Math.round(a.opacity) !== Math.round(b.opacity)) count += 1;
  if (Math.round(a.blendStrength) !== Math.round(b.blendStrength)) count += 1;
  if (Boolean(a.aligned) !== Boolean(b.aligned)) count += 1;
  return count;
}

export function formatRetouchHealParamsSummary(params: RetouchHealBrushRecipeParams): string {
  const modeLabel = params.activeMode === "clone_stamp" ? "複製" : "修復";
  const detail =
    params.activeMode === "clone_stamp"
      ? params.aligned
        ? "連動ON"
        : "連動OFF"
      : `なじませ ${Math.round(params.blendStrength)}%`;
  return `${modeLabel} ${Math.round(params.radiusPx)}px / 硬${Math.round(params.hardness)}% / ${detail}`;
}

export function createEmptyRetouchHealPresetStore(): RetouchHealPresetStoreState {
  return { customRecipes: [], favoriteIds: [], warning: null };
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

export function listAllRetouchHealRecipes(
  store: RetouchHealPresetStoreState,
): readonly RetouchHealBrushRecipe[] {
  const favSet = new Set(store.favoriteIds);
  const builtIns: RetouchHealBrushRecipe[] = BUILTIN_SEED.map((item) => ({
    ...item,
    favorite: favSet.has(item.id),
  }));
  const customs: RetouchHealBrushRecipe[] = store.customRecipes.map((item) => ({
    ...item,
    favorite: favSet.has(item.id) || item.favorite,
  }));
  return sortRetouchHealRecipes([...builtIns, ...customs]);
}

export function sortRetouchHealRecipes(
  recipes: readonly RetouchHealBrushRecipe[],
): readonly RetouchHealBrushRecipe[] {
  return [...recipes].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.isBuiltIn !== b.isBuiltIn) return a.isBuiltIn ? -1 : 1;
    if (!a.isBuiltIn && !b.isBuiltIn && a.updatedAt !== b.updatedAt) {
      return b.updatedAt - a.updatedAt;
    }
    return a.label.localeCompare(b.label, "ja");
  });
}

export function filterRetouchHealRecipes(
  recipes: readonly RetouchHealBrushRecipe[],
  query: string,
): readonly RetouchHealBrushRecipe[] {
  const needle = stripControlChars(query).trim().toLowerCase();
  if (!needle) return recipes;
  return recipes.filter((recipe) => {
    const modeLabel = RETOUCH_MODE_LABELS[recipe.params.activeMode];
    const haystack = `${recipe.label} ${recipe.memo} ${modeLabel}`.toLowerCase();
    return haystack.includes(needle);
  });
}

function generateCustomRecipeId(existing: readonly RetouchHealBrushRecipe[]): string {
  const used = new Set(existing.map((r) => r.id));
  const base = Date.now().toString(36);
  let seq = 1;
  while (used.has(`custom-${base}-${seq}`)) {
    seq += 1;
  }
  return `custom-${base}-${seq}`;
}

function persistPresetStore(store: RetouchHealPresetStoreState): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(
      RETOUCH_HEAL_PRESETS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        customRecipes: store.customRecipes,
        favoriteIds: store.favoriteIds,
      }),
    );
  } catch {
    // Ignore quota/storage errors to keep editing responsive.
  }
}

export function loadRetouchHealPresetStore(): RetouchHealPresetStoreState {
  const storage = getSafeStorage();
  if (!storage) return createEmptyRetouchHealPresetStore();
  let raw: string | null = null;
  try {
    raw = storage.getItem(RETOUCH_HEAL_PRESETS_STORAGE_KEY);
  } catch {
    return createEmptyRetouchHealPresetStore();
  }
  if (!raw) return createEmptyRetouchHealPresetStore();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        customRecipes: [],
        favoriteIds: [],
        warning: "保存済みレシピの形式が破損していたため、既定レシピのみで復旧しました。",
      };
    }
    const rec = parsed as Record<string, unknown>;
    if (!Array.isArray(rec.customRecipes)) {
      return {
        customRecipes: [],
        favoriteIds: [],
        warning: "保存済みレシピ一覧を読み込めなかったため、既定レシピのみで復旧しました。",
      };
    }
    const builtInNames = new Set(BUILTIN_SEED.map((b) => b.label));
    const customRecipes: RetouchHealBrushRecipe[] = [];
    let droppedCount = 0;
    for (const entry of rec.customRecipes) {
      if (!entry || typeof entry !== "object") {
        droppedCount += 1;
        continue;
      }
      const item = entry as Record<string, unknown>;
      const id = typeof item.id === "string" && item.id.trim().length > 0 ? item.id.trim() : null;
      const { text: label } = sanitizeText(item.label, MAX_LABEL_LENGTH);
      if (!id || !label || builtInNames.has(label)) {
        droppedCount += 1;
        continue;
      }
      const { text: memo } = sanitizeText(
        typeof item.memo === "string" ? item.memo : "",
        MAX_MEMO_LENGTH,
      );
      const { params } = sanitizeRetouchHealParams(item.params);
      const updatedAt =
        typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt) ? item.updatedAt : 0;
      customRecipes.push({
        id,
        label,
        memo,
        params,
        isBuiltIn: false,
        favorite: Boolean(item.favorite),
        updatedAt,
      });
      if (customRecipes.length >= MAX_CUSTOM_RECIPES) break;
    }
    const favoriteIds = Array.isArray(rec.favoriteIds)
      ? rec.favoriteIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : [];
    return {
      customRecipes,
      favoriteIds,
      warning:
        droppedCount > 0 ? `不正なレシピ項目 ${droppedCount}件 をスキップして復旧しました。` : null,
    };
  } catch {
    return {
      customRecipes: [],
      favoriteIds: [],
      warning: "保存済みレシピが破損していたため、既定レシピのみで復旧しました。",
    };
  }
}

export function saveCustomRetouchHealRecipe(
  store: RetouchHealPresetStoreState,
  input: { label: string; memo?: string; params: RetouchHealBrushRecipeParams },
  now = Date.now(),
): SaveRetouchRecipeResult {
  const { text: label } = sanitizeText(input.label, MAX_LABEL_LENGTH);
  if (!label) {
    return { ok: false, error: "レシピ名を入力してください。" };
  }
  if (BUILTIN_SEED.some((item) => item.label === label)) {
    return { ok: false, error: "既定レシピと同名は使用できません。別の名前を入力してください。" };
  }
  if (store.customRecipes.length >= MAX_CUSTOM_RECIPES) {
    return { ok: false, error: `独自レシピは最大 ${MAX_CUSTOM_RECIPES}件 まで保存できます。` };
  }
  const { text: memo } = sanitizeText(input.memo ?? "", MAX_MEMO_LENGTH);
  const { params } = sanitizeRetouchHealParams(input.params);
  const recipe: RetouchHealBrushRecipe = {
    id: generateCustomRecipeId(store.customRecipes),
    label,
    memo,
    params,
    isBuiltIn: false,
    favorite: false,
    updatedAt: now,
  };
  const nextState: RetouchHealPresetStoreState = {
    customRecipes: [recipe, ...store.customRecipes],
    favoriteIds: store.favoriteIds,
    warning: null,
  };
  persistPresetStore(nextState);
  return { ok: true, state: nextState, recipe };
}

export function toggleRetouchHealRecipeFavorite(
  store: RetouchHealPresetStoreState,
  recipeId: string,
): RetouchHealPresetStoreState {
  const favSet = new Set(store.favoriteIds);
  const existsCustom = store.customRecipes.find((item) => item.id === recipeId);
  const existsBuiltIn = BUILTIN_SEED.some((item) => item.id === recipeId);
  if (!existsCustom && !existsBuiltIn) return store;

  const isCurrentlyFav = favSet.has(recipeId) || Boolean(existsCustom?.favorite);
  if (isCurrentlyFav) {
    favSet.delete(recipeId);
  } else {
    favSet.add(recipeId);
  }
  const nextCustom = existsCustom
    ? store.customRecipes.map((item) =>
        item.id === recipeId ? { ...item, favorite: !isCurrentlyFav } : item,
      )
    : store.customRecipes;
  const nextState: RetouchHealPresetStoreState = {
    customRecipes: nextCustom,
    favoriteIds: Array.from(favSet),
    warning: null,
  };
  persistPresetStore(nextState);
  return nextState;
}

export function deleteCustomRetouchHealRecipe(
  store: RetouchHealPresetStoreState,
  recipeId: string,
): DeleteRetouchRecipeResult {
  if (BUILTIN_SEED.some((item) => item.id === recipeId)) {
    return { ok: false, error: "既定の仕上げレシピは削除できません。" };
  }
  const exists = store.customRecipes.some((item) => item.id === recipeId);
  if (!exists) {
    return { ok: false, error: "対象の独自レシピが見つかりません。" };
  }
  const nextState: RetouchHealPresetStoreState = {
    customRecipes: store.customRecipes.filter((item) => item.id !== recipeId),
    favoriteIds: store.favoriteIds.filter((id) => id !== recipeId),
    warning: null,
  };
  persistPresetStore(nextState);
  return { ok: true, state: nextState };
}

export function saveRetouchHealClipboard(
  params: RetouchHealBrushRecipeParams,
): RetouchHealBrushRecipeParams {
  const { params: safe } = sanitizeRetouchHealParams(params);
  const storage = getSafeStorage();
  if (storage) {
    try {
      storage.setItem(RETOUCH_HEAL_CLIPBOARD_STORAGE_KEY, JSON.stringify(safe));
    } catch {
      // Ignore storage errors.
    }
  }
  return safe;
}

export function loadRetouchHealClipboard(): RetouchHealBrushRecipeParams | null {
  const storage = getSafeStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(RETOUCH_HEAL_CLIPBOARD_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return sanitizeRetouchHealParams(parsed).params;
  } catch {
    return null;
  }
}

export function createEmptyRetouchHealHistory(): RetouchHealHistoryState {
  return { past: [], future: [] };
}

export function pushRetouchHealHistory(
  history: RetouchHealHistoryState,
  previousParams: RetouchHealBrushRecipeParams,
): RetouchHealHistoryState {
  const safePrev = sanitizeRetouchHealParams(previousParams).params;
  const trimmedPast =
    history.past.length >= RETOUCH_HEAL_HISTORY_LIMIT
      ? history.past.slice(history.past.length - RETOUCH_HEAL_HISTORY_LIMIT + 1)
      : history.past;
  return {
    past: [...trimmedPast, safePrev],
    future: [],
  };
}

export function stepUndoRetouchHealHistory(
  history: RetouchHealHistoryState,
  currentParams: RetouchHealBrushRecipeParams,
): { history: RetouchHealHistoryState; nextParams: RetouchHealBrushRecipeParams } | null {
  if (history.past.length === 0) return null;
  const nextParams = history.past[history.past.length - 1];
  const remainingPast = history.past.slice(0, -1);
  const safeCurrent = sanitizeRetouchHealParams(currentParams).params;
  const trimmedFuture =
    history.future.length >= RETOUCH_HEAL_HISTORY_LIMIT
      ? history.future.slice(history.future.length - RETOUCH_HEAL_HISTORY_LIMIT + 1)
      : history.future;
  return {
    history: {
      past: remainingPast,
      future: [...trimmedFuture, safeCurrent],
    },
    nextParams,
  };
}

export function stepRedoRetouchHealHistory(
  history: RetouchHealHistoryState,
  currentParams: RetouchHealBrushRecipeParams,
): { history: RetouchHealHistoryState; nextParams: RetouchHealBrushRecipeParams } | null {
  if (history.future.length === 0) return null;
  const nextParams = history.future[history.future.length - 1];
  const remainingFuture = history.future.slice(0, -1);
  const safeCurrent = sanitizeRetouchHealParams(currentParams).params;
  const trimmedPast =
    history.past.length >= RETOUCH_HEAL_HISTORY_LIMIT
      ? history.past.slice(history.past.length - RETOUCH_HEAL_HISTORY_LIMIT + 1)
      : history.past;
  return {
    history: {
      past: [...trimmedPast, safeCurrent],
      future: remainingFuture,
    },
    nextParams,
  };
}

export function exportRetouchHealPackJson(
  customRecipes: readonly RetouchHealBrushRecipe[],
): ExportRetouchPackResult {
  if (customRecipes.length === 0) {
    return { ok: false, error: "書き出す独自レシピがありません。先にレシピを保存してください。" };
  }
  const doc: RetouchHealPackDocument = {
    format: RETOUCH_HEAL_PACK_FORMAT,
    version: RETOUCH_HEAL_PACK_VERSION,
    recipes: customRecipes.map((recipe) => ({
      name: sanitizeText(recipe.label, MAX_LABEL_LENGTH).text,
      memo: sanitizeText(recipe.memo, MAX_MEMO_LENGTH).text,
      activeMode: recipe.params.activeMode,
      radiusPx: Math.round(recipe.params.radiusPx),
      hardness: Math.round(recipe.params.hardness),
      opacity: Math.round(recipe.params.opacity),
      blendStrength: Math.round(recipe.params.blendStrength),
      aligned: Boolean(recipe.params.aligned),
      favorite: Boolean(recipe.favorite),
    })),
  };
  return { ok: true, json: JSON.stringify(doc, null, 2), count: doc.recipes.length };
}

function buildUniqueRecipeName(baseName: string, usedNames: Set<string>): string {
  let seq = 2;
  let candidate = `${baseName} (${seq})`.slice(0, MAX_LABEL_LENGTH);
  while (usedNames.has(candidate)) {
    seq += 1;
    const suffix = ` (${seq})`;
    candidate = `${baseName.slice(0, Math.max(1, MAX_LABEL_LENGTH - suffix.length))}${suffix}`;
  }
  return candidate;
}

export function importRetouchHealPackJson(
  store: RetouchHealPresetStoreState,
  jsonText: string,
  policy: RetouchHealImportConflictPolicy,
  now = Date.now(),
): ImportRetouchPackResult {
  if (!jsonText.trim()) {
    return { ok: false, error: "取り込む設定データを入力または選択してください。" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: "設定データの形式が正しくありません（JSON 構文エラー）。" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "設定データの構造が不正です。" };
  }
  const doc = parsed as Record<string, unknown>;
  if (doc.format !== RETOUCH_HEAL_PACK_FORMAT || doc.version !== RETOUCH_HEAL_PACK_VERSION) {
    return { ok: false, error: "対応していない設定データ形式またはバージョンです。" };
  }
  if (!Array.isArray(doc.recipes)) {
    return { ok: false, error: "設定データ内にレシピ一覧が見つかりません。" };
  }

  const builtInNames = new Set(BUILTIN_SEED.map((item) => item.label));
  let nextCustom = [...store.customRecipes];
  const favSet = new Set(store.favoriteIds);
  const usedNames = new Set<string>([...builtInNames, ...nextCustom.map((item) => item.label)]);

  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let protectedCount = 0;
  let sanitizedCount = 0;

  for (const rawItem of doc.recipes.slice(0, MAX_PACK_RECIPES)) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      skippedCount += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const nameResult = sanitizeText(item.name, MAX_LABEL_LENGTH);
    if (!nameResult.text) {
      skippedCount += 1;
      continue;
    }
    const memoResult = sanitizeText(
      typeof item.memo === "string" ? item.memo : "",
      MAX_MEMO_LENGTH,
    );
    const paramResult = sanitizeRetouchHealParams(item);
    if (nameResult.changed || memoResult.changed || paramResult.sanitized) {
      sanitizedCount += 1;
    }
    const favorite = Boolean(item.favorite);

    if (builtInNames.has(nameResult.text)) {
      if (policy === "rename") {
        if (nextCustom.length >= MAX_CUSTOM_RECIPES) {
          skippedCount += 1;
          continue;
        }
        const renamed = buildUniqueRecipeName(nameResult.text, usedNames);
        const recipe: RetouchHealBrushRecipe = {
          id: generateCustomRecipeId(nextCustom),
          label: renamed,
          memo: memoResult.text,
          params: paramResult.params,
          isBuiltIn: false,
          favorite,
          updatedAt: now,
        };
        nextCustom = [recipe, ...nextCustom];
        usedNames.add(renamed);
        if (favorite) favSet.add(recipe.id);
        renamedCount += 1;
      } else {
        protectedCount += 1;
      }
      continue;
    }

    const existingIdx = nextCustom.findIndex((entry) => entry.label === nameResult.text);
    if (existingIdx >= 0) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        const existing = nextCustom[existingIdx];
        nextCustom[existingIdx] = {
          ...existing,
          memo: memoResult.text,
          params: paramResult.params,
          favorite,
          updatedAt: now,
        };
        if (favorite) favSet.add(existing.id);
        else favSet.delete(existing.id);
        overwrittenCount += 1;
        continue;
      }
      if (nextCustom.length >= MAX_CUSTOM_RECIPES) {
        skippedCount += 1;
        continue;
      }
      const renamed = buildUniqueRecipeName(nameResult.text, usedNames);
      const recipe: RetouchHealBrushRecipe = {
        id: generateCustomRecipeId(nextCustom),
        label: renamed,
        memo: memoResult.text,
        params: paramResult.params,
        isBuiltIn: false,
        favorite,
        updatedAt: now,
      };
      nextCustom = [recipe, ...nextCustom];
      usedNames.add(renamed);
      if (favorite) favSet.add(recipe.id);
      renamedCount += 1;
      continue;
    }

    if (nextCustom.length >= MAX_CUSTOM_RECIPES) {
      skippedCount += 1;
      continue;
    }
    const recipe: RetouchHealBrushRecipe = {
      id: generateCustomRecipeId(nextCustom),
      label: nameResult.text,
      memo: memoResult.text,
      params: paramResult.params,
      isBuiltIn: false,
      favorite,
      updatedAt: now,
    };
    nextCustom = [recipe, ...nextCustom];
    usedNames.add(nameResult.text);
    if (favorite) favSet.add(recipe.id);
    addedCount += 1;
  }

  const totalApplied = addedCount + overwrittenCount + renamedCount;
  if (totalApplied === 0 && skippedCount === 0 && protectedCount === 0) {
    return { ok: false, error: "取り込める有効なレシピが見つかりませんでした。" };
  }

  const nextState: RetouchHealPresetStoreState = {
    customRecipes: nextCustom,
    favoriteIds: Array.from(favSet),
    warning: null,
  };
  persistPresetStore(nextState);

  const parts: string[] = [];
  if (addedCount > 0) parts.push(`追加 ${addedCount}件`);
  if (overwrittenCount > 0) parts.push(`上書き ${overwrittenCount}件`);
  if (renamedCount > 0) parts.push(`別名保存 ${renamedCount}件`);
  if (skippedCount > 0) parts.push(`スキップ ${skippedCount}件`);
  if (protectedCount > 0) parts.push(`既定保護 ${protectedCount}件`);
  if (sanitizedCount > 0) parts.push(`安全補正 ${sanitizedCount}件`);

  return {
    ok: true,
    state: nextState,
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    protectedCount,
    sanitizedCount,
    summary: parts.length > 0 ? `取り込み完了: ${parts.join(" / ")}` : "変更はありませんでした。",
  };
}

export function detectRetouchHealSensitiveLeak(text: string): readonly string[] {
  const leaks: string[] = [];
  if (/retouch_|recipe_|custom-|builtin-/i.test(text)) leaks.push("internal-id");
  if (/"id"\s*:/i.test(text)) leaks.push("id-field");
  if (/\/Users\/|\/home\/|[A-Za-z]:\\|file:\/\//i.test(text)) leaks.push("local-path");
  return leaks;
}
