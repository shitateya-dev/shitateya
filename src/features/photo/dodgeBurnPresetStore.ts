/**
 * Pure-TypeScript preset, clipboard, A/B snapshot, bidirectional history, and
 * JSON pack share store for the Dodge / Burn / Sponge retouch panel.
 *
 * Zero React or DOM-rendering dependencies; all storage accesses are guarded
 * for SSR and corrupted-payload recovery.
 */

import {
  DODGE_BURN_DEFAULT_EXPOSURE,
  DODGE_BURN_DEFAULT_HARDNESS,
  DODGE_BURN_DEFAULT_RADIUS_PX,
  DODGE_BURN_EXPOSURE_MAX,
  DODGE_BURN_EXPOSURE_MIN,
  DODGE_BURN_HARDNESS_MAX,
  DODGE_BURN_HARDNESS_MIN,
  DODGE_BURN_MODE_LABELS,
  DODGE_BURN_RADIUS_PX_MAX,
  DODGE_BURN_RADIUS_PX_MIN,
  type DodgeBurnToolMode,
  isDodgeBurnToolMode,
  isTonalRangeTarget,
  type LayerDodgeBurnState,
  TONAL_RANGE_LABELS,
  type TonalRangeTarget,
} from "./dodgeBurnEngine";

export const DODGE_BURN_PRESETS_STORAGE_KEY = "shitateya.dodge-burn-presets.v1";
export const DODGE_BURN_CLIPBOARD_STORAGE_KEY = "shitateya.dodge-burn-clipboard.v1";
export const DODGE_BURN_PACK_FORMAT = "shitateya.dodge-burn-pack";
export const DODGE_BURN_PACK_VERSION = 1;
export const DODGE_BURN_HISTORY_LIMIT = 50;

export type DodgeBurnImportConflictPolicy = "skip" | "overwrite" | "rename";

export interface DodgeBurnBrushRecipeParams {
  readonly mode: DodgeBurnToolMode;
  readonly range: TonalRangeTarget;
  readonly exposurePct: number;
  readonly radiusPx: number;
  readonly hardness: number;
  readonly protectTones: boolean;
}

export interface DodgeBurnBrushRecipe {
  readonly id: string;
  readonly label: string;
  readonly memo: string;
  readonly params: DodgeBurnBrushRecipeParams;
  readonly isBuiltIn: boolean;
  readonly favorite: boolean;
  readonly updatedAt: number;
}

export interface DodgeBurnPresetStoreState {
  readonly customRecipes: readonly DodgeBurnBrushRecipe[];
  readonly favoriteIds: readonly string[];
  readonly warning: string | null;
}

export interface DodgeBurnHistoryState {
  readonly past: readonly DodgeBurnBrushRecipeParams[];
  readonly future: readonly DodgeBurnBrushRecipeParams[];
}

export interface DodgeBurnPackRecipeItem {
  readonly name: string;
  readonly memo: string;
  readonly mode: DodgeBurnToolMode;
  readonly range: TonalRangeTarget;
  readonly exposurePct: number;
  readonly radiusPx: number;
  readonly hardness: number;
  readonly protectTones: boolean;
  readonly favorite: boolean;
}

export interface DodgeBurnPackDocument {
  readonly format: typeof DODGE_BURN_PACK_FORMAT;
  readonly version: typeof DODGE_BURN_PACK_VERSION;
  readonly recipes: readonly DodgeBurnPackRecipeItem[];
}

export type SaveRecipeResult =
  | {
      readonly ok: true;
      readonly state: DodgeBurnPresetStoreState;
      readonly recipe: DodgeBurnBrushRecipe;
    }
  | { readonly ok: false; readonly error: string };

export type DeleteRecipeResult =
  | { readonly ok: true; readonly state: DodgeBurnPresetStoreState }
  | { readonly ok: false; readonly error: string };

export type ExportPackResult =
  | { readonly ok: true; readonly json: string; readonly count: number }
  | { readonly ok: false; readonly error: string };

export type ImportPackResult =
  | {
      readonly ok: true;
      readonly state: DodgeBurnPresetStoreState;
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

const BUILTIN_SEED: readonly Omit<DodgeBurnBrushRecipe, "favorite">[] = [
  {
    id: "builtin-skin-highlight",
    label: "肌ハイライト",
    memo: "頬や鼻筋の明るさを自然に持ち上げる定番設定",
    params: {
      mode: "dodge",
      range: "highlights",
      exposurePct: 22,
      radiusPx: 44,
      hardness: 20,
      protectTones: true,
    },
    isBuiltIn: true,
    updatedAt: 0,
  },
  {
    id: "builtin-hair-gloss",
    label: "髪のツヤ",
    memo: "キューティクル沿いに細くツヤを入れる設定",
    params: {
      mode: "dodge",
      range: "highlights",
      exposurePct: 38,
      radiusPx: 20,
      hardness: 45,
      protectTones: true,
    },
    isBuiltIn: true,
    updatedAt: 0,
  },
  {
    id: "builtin-shadow-tighten",
    label: "影締め",
    memo: "輪郭や落とし影を柔らかく引き締める設定",
    params: {
      mode: "burn",
      range: "shadows",
      exposurePct: 28,
      radiusPx: 56,
      hardness: 25,
      protectTones: true,
    },
    isBuiltIn: true,
    updatedAt: 0,
  },
  {
    id: "builtin-subject-saturation",
    label: "主役彩度UP",
    memo: "視線を集めたい主役の色味を穏やかに引き立てる設定",
    params: {
      mode: "sponge_saturate",
      range: "midtones",
      exposurePct: 32,
      radiusPx: 36,
      hardness: 30,
      protectTones: true,
    },
    isBuiltIn: true,
    updatedAt: 0,
  },
];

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

export function extractDodgeBurnParams(
  state: Pick<
    LayerDodgeBurnState,
    "mode" | "range" | "exposurePct" | "radiusPx" | "hardness" | "protectTones"
  >,
): DodgeBurnBrushRecipeParams {
  return {
    mode: state.mode,
    range: state.range,
    exposurePct: Math.round(state.exposurePct),
    radiusPx: Math.round(state.radiusPx),
    hardness: Math.round(state.hardness),
    protectTones: Boolean(state.protectTones),
  };
}

export function sanitizeDodgeBurnParams(raw: unknown): {
  params: DodgeBurnBrushRecipeParams;
  sanitized: boolean;
} {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const modeOk = isDodgeBurnToolMode(rec.mode);
  const rangeOk = isTonalRangeTarget(rec.range);
  const exposure = clampRounded(
    rec.exposurePct,
    DODGE_BURN_EXPOSURE_MIN,
    DODGE_BURN_EXPOSURE_MAX,
    DODGE_BURN_DEFAULT_EXPOSURE,
  );
  const radius = clampRounded(
    rec.radiusPx,
    DODGE_BURN_RADIUS_PX_MIN,
    DODGE_BURN_RADIUS_PX_MAX,
    DODGE_BURN_DEFAULT_RADIUS_PX,
  );
  const hardness = clampRounded(
    rec.hardness,
    DODGE_BURN_HARDNESS_MIN,
    DODGE_BURN_HARDNESS_MAX,
    DODGE_BURN_DEFAULT_HARDNESS,
  );
  const protectOk = typeof rec.protectTones === "boolean";
  return {
    params: {
      mode: isDodgeBurnToolMode(rec.mode) ? rec.mode : "dodge",
      range: isTonalRangeTarget(rec.range) ? rec.range : "midtones",
      exposurePct: exposure.value,
      radiusPx: radius.value,
      hardness: hardness.value,
      protectTones: protectOk ? (rec.protectTones as boolean) : true,
    },
    sanitized:
      !modeOk ||
      !rangeOk ||
      exposure.sanitized ||
      radius.sanitized ||
      hardness.sanitized ||
      !protectOk,
  };
}

export function areDodgeBurnParamsEqual(
  a: DodgeBurnBrushRecipeParams | null | undefined,
  b: DodgeBurnBrushRecipeParams | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    a.mode === b.mode &&
    a.range === b.range &&
    Math.round(a.exposurePct) === Math.round(b.exposurePct) &&
    Math.round(a.radiusPx) === Math.round(b.radiusPx) &&
    Math.round(a.hardness) === Math.round(b.hardness) &&
    Boolean(a.protectTones) === Boolean(b.protectTones)
  );
}

export function countDodgeBurnDiffs(
  a: DodgeBurnBrushRecipeParams | null | undefined,
  b: DodgeBurnBrushRecipeParams | null | undefined,
): number {
  if (!a || !b) return 0;
  let count = 0;
  if (a.mode !== b.mode) count += 1;
  if (a.range !== b.range) count += 1;
  if (Math.round(a.exposurePct) !== Math.round(b.exposurePct)) count += 1;
  if (Math.round(a.radiusPx) !== Math.round(b.radiusPx)) count += 1;
  if (Math.round(a.hardness) !== Math.round(b.hardness)) count += 1;
  if (Boolean(a.protectTones) !== Boolean(b.protectTones)) count += 1;
  return count;
}

export function formatDodgeBurnParamsSummary(params: DodgeBurnBrushRecipeParams): string {
  const shortMode =
    params.mode === "dodge"
      ? "覆い焼き"
      : params.mode === "burn"
        ? "焼き込み"
        : params.mode === "sponge_saturate"
          ? "彩度UP"
          : "彩度DOWN";
  return `${shortMode}・${TONAL_RANGE_LABELS[params.range]} ${Math.round(params.exposurePct)}% / ${Math.round(params.radiusPx)}px`;
}

export function createEmptyDodgeBurnPresetStore(): DodgeBurnPresetStoreState {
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

export function listAllDodgeBurnRecipes(
  store: DodgeBurnPresetStoreState,
): readonly DodgeBurnBrushRecipe[] {
  const favSet = new Set(store.favoriteIds);
  const builtIns: DodgeBurnBrushRecipe[] = BUILTIN_SEED.map((item) => ({
    ...item,
    favorite: favSet.has(item.id),
  }));
  const customs: DodgeBurnBrushRecipe[] = store.customRecipes.map((item) => ({
    ...item,
    favorite: favSet.has(item.id) || item.favorite,
  }));
  return sortDodgeBurnRecipes([...builtIns, ...customs]);
}

export function sortDodgeBurnRecipes(
  recipes: readonly DodgeBurnBrushRecipe[],
): readonly DodgeBurnBrushRecipe[] {
  return [...recipes].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.isBuiltIn !== b.isBuiltIn) return a.isBuiltIn ? -1 : 1;
    if (!a.isBuiltIn && !b.isBuiltIn && a.updatedAt !== b.updatedAt) {
      return b.updatedAt - a.updatedAt;
    }
    return a.label.localeCompare(b.label, "ja");
  });
}

export function filterDodgeBurnRecipes(
  recipes: readonly DodgeBurnBrushRecipe[],
  query: string,
): readonly DodgeBurnBrushRecipe[] {
  const needle = stripControlChars(query).trim().toLowerCase();
  if (!needle) return recipes;
  return recipes.filter((recipe) => {
    const modeLabel = DODGE_BURN_MODE_LABELS[recipe.params.mode];
    const rangeLabel = TONAL_RANGE_LABELS[recipe.params.range];
    const haystack = `${recipe.label} ${recipe.memo} ${modeLabel} ${rangeLabel}`.toLowerCase();
    return haystack.includes(needle);
  });
}

function generateCustomRecipeId(existing: readonly DodgeBurnBrushRecipe[]): string {
  const used = new Set(existing.map((r) => r.id));
  const base = Date.now().toString(36);
  let seq = 1;
  while (used.has(`custom-${base}-${seq}`)) {
    seq += 1;
  }
  return `custom-${base}-${seq}`;
}

function persistPresetStore(store: DodgeBurnPresetStoreState): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(
      DODGE_BURN_PRESETS_STORAGE_KEY,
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

export function loadDodgeBurnPresetStore(): DodgeBurnPresetStoreState {
  const storage = getSafeStorage();
  if (!storage) return createEmptyDodgeBurnPresetStore();
  let raw: string | null = null;
  try {
    raw = storage.getItem(DODGE_BURN_PRESETS_STORAGE_KEY);
  } catch {
    return createEmptyDodgeBurnPresetStore();
  }
  if (!raw) return createEmptyDodgeBurnPresetStore();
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
    const customRecipes: DodgeBurnBrushRecipe[] = [];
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
      const { params } = sanitizeDodgeBurnParams(item.params);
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

export function saveCustomDodgeBurnRecipe(
  store: DodgeBurnPresetStoreState,
  input: { label: string; memo?: string; params: DodgeBurnBrushRecipeParams },
  now = Date.now(),
): SaveRecipeResult {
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
  const { params } = sanitizeDodgeBurnParams(input.params);
  const recipe: DodgeBurnBrushRecipe = {
    id: generateCustomRecipeId(store.customRecipes),
    label,
    memo,
    params,
    isBuiltIn: false,
    favorite: false,
    updatedAt: now,
  };
  const nextState: DodgeBurnPresetStoreState = {
    customRecipes: [recipe, ...store.customRecipes],
    favoriteIds: store.favoriteIds,
    warning: null,
  };
  persistPresetStore(nextState);
  return { ok: true, state: nextState, recipe };
}

export function toggleDodgeBurnRecipeFavorite(
  store: DodgeBurnPresetStoreState,
  recipeId: string,
): DodgeBurnPresetStoreState {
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
  const nextState: DodgeBurnPresetStoreState = {
    customRecipes: nextCustom,
    favoriteIds: Array.from(favSet),
    warning: null,
  };
  persistPresetStore(nextState);
  return nextState;
}

export function deleteCustomDodgeBurnRecipe(
  store: DodgeBurnPresetStoreState,
  recipeId: string,
): DeleteRecipeResult {
  if (BUILTIN_SEED.some((item) => item.id === recipeId)) {
    return { ok: false, error: "既定の仕上げレシピは削除できません。" };
  }
  const exists = store.customRecipes.some((item) => item.id === recipeId);
  if (!exists) {
    return { ok: false, error: "対象の独自レシピが見つかりません。" };
  }
  const nextState: DodgeBurnPresetStoreState = {
    customRecipes: store.customRecipes.filter((item) => item.id !== recipeId),
    favoriteIds: store.favoriteIds.filter((id) => id !== recipeId),
    warning: null,
  };
  persistPresetStore(nextState);
  return { ok: true, state: nextState };
}

export function saveDodgeBurnClipboard(
  params: DodgeBurnBrushRecipeParams,
): DodgeBurnBrushRecipeParams {
  const { params: safe } = sanitizeDodgeBurnParams(params);
  const storage = getSafeStorage();
  if (storage) {
    try {
      storage.setItem(DODGE_BURN_CLIPBOARD_STORAGE_KEY, JSON.stringify(safe));
    } catch {
      // Ignore storage errors.
    }
  }
  return safe;
}

export function loadDodgeBurnClipboard(): DodgeBurnBrushRecipeParams | null {
  const storage = getSafeStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(DODGE_BURN_CLIPBOARD_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return sanitizeDodgeBurnParams(parsed).params;
  } catch {
    return null;
  }
}

export function createEmptyDodgeBurnHistory(): DodgeBurnHistoryState {
  return { past: [], future: [] };
}

export function pushDodgeBurnHistory(
  history: DodgeBurnHistoryState,
  previousParams: DodgeBurnBrushRecipeParams,
): DodgeBurnHistoryState {
  const safePrev = sanitizeDodgeBurnParams(previousParams).params;
  const trimmedPast =
    history.past.length >= DODGE_BURN_HISTORY_LIMIT
      ? history.past.slice(history.past.length - DODGE_BURN_HISTORY_LIMIT + 1)
      : history.past;
  return {
    past: [...trimmedPast, safePrev],
    future: [],
  };
}

export function stepUndoDodgeBurnHistory(
  history: DodgeBurnHistoryState,
  currentParams: DodgeBurnBrushRecipeParams,
): { history: DodgeBurnHistoryState; nextParams: DodgeBurnBrushRecipeParams } | null {
  if (history.past.length === 0) return null;
  const nextParams = history.past[history.past.length - 1];
  const remainingPast = history.past.slice(0, -1);
  const safeCurrent = sanitizeDodgeBurnParams(currentParams).params;
  const trimmedFuture =
    history.future.length >= DODGE_BURN_HISTORY_LIMIT
      ? history.future.slice(history.future.length - DODGE_BURN_HISTORY_LIMIT + 1)
      : history.future;
  return {
    history: {
      past: remainingPast,
      future: [...trimmedFuture, safeCurrent],
    },
    nextParams,
  };
}

export function stepRedoDodgeBurnHistory(
  history: DodgeBurnHistoryState,
  currentParams: DodgeBurnBrushRecipeParams,
): { history: DodgeBurnHistoryState; nextParams: DodgeBurnBrushRecipeParams } | null {
  if (history.future.length === 0) return null;
  const nextParams = history.future[history.future.length - 1];
  const remainingFuture = history.future.slice(0, -1);
  const safeCurrent = sanitizeDodgeBurnParams(currentParams).params;
  const trimmedPast =
    history.past.length >= DODGE_BURN_HISTORY_LIMIT
      ? history.past.slice(history.past.length - DODGE_BURN_HISTORY_LIMIT + 1)
      : history.past;
  return {
    history: {
      past: [...trimmedPast, safeCurrent],
      future: remainingFuture,
    },
    nextParams,
  };
}

export function exportDodgeBurnPackJson(
  customRecipes: readonly DodgeBurnBrushRecipe[],
): ExportPackResult {
  if (customRecipes.length === 0) {
    return { ok: false, error: "書き出す独自レシピがありません。先にレシピを保存してください。" };
  }
  const doc: DodgeBurnPackDocument = {
    format: DODGE_BURN_PACK_FORMAT,
    version: DODGE_BURN_PACK_VERSION,
    recipes: customRecipes.map((recipe) => ({
      name: sanitizeText(recipe.label, MAX_LABEL_LENGTH).text,
      memo: sanitizeText(recipe.memo, MAX_MEMO_LENGTH).text,
      mode: recipe.params.mode,
      range: recipe.params.range,
      exposurePct: Math.round(recipe.params.exposurePct),
      radiusPx: Math.round(recipe.params.radiusPx),
      hardness: Math.round(recipe.params.hardness),
      protectTones: Boolean(recipe.params.protectTones),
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

export function importDodgeBurnPackJson(
  store: DodgeBurnPresetStoreState,
  jsonText: string,
  policy: DodgeBurnImportConflictPolicy,
  now = Date.now(),
): ImportPackResult {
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
  if (doc.format !== DODGE_BURN_PACK_FORMAT || doc.version !== DODGE_BURN_PACK_VERSION) {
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
    const paramResult = sanitizeDodgeBurnParams(item);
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
        const recipe: DodgeBurnBrushRecipe = {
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
      // policy === "rename"
      if (nextCustom.length >= MAX_CUSTOM_RECIPES) {
        skippedCount += 1;
        continue;
      }
      const renamed = buildUniqueRecipeName(nameResult.text, usedNames);
      const recipe: DodgeBurnBrushRecipe = {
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
    const recipe: DodgeBurnBrushRecipe = {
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

  const nextState: DodgeBurnPresetStoreState = {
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

export function detectDodgeBurnSensitiveLeak(text: string): readonly string[] {
  const leaks: string[] = [];
  if (/dodge_|recipe_|custom-|builtin-/i.test(text)) leaks.push("internal-id");
  if (/"id"\s*:/i.test(text)) leaks.push("id-field");
  if (/\/Users\/|\/home\/|[A-Za-z]:\\|file:\/\//i.test(text)) leaks.push("local-path");
  return leaks;
}
