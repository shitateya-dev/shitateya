/**
 * Pure-TypeScript preset, clipboard, A/B snapshot, bidirectional history, and
 * JSON pack share store for the Pen Cutout (freeform contour path) panel.
 *
 * Zero React or DOM-rendering dependencies; all storage accesses are guarded
 * for SSR and corrupted-payload recovery. Exported JSON strips internal point
 * IDs (`pen_pt_*`) and emits only normalized `{ x, y }` coordinates.
 */

import {
  nextPenCutoutPointId,
  PEN_CUTOUT_EXPAND_MAX,
  PEN_CUTOUT_EXPAND_MIN,
  PEN_CUTOUT_FEATHER_MAX,
  PEN_CUTOUT_FEATHER_MIN,
  PEN_CUTOUT_PRESETS,
  type PenCutoutConfig,
  type PenCutoutCurveMode,
  type PenCutoutPoint,
} from "./penCutoutEngine";

export const PEN_CUTOUT_PRESETS_STORAGE_KEY = "shitateya.pen-cutout-presets.v1";
export const PEN_CUTOUT_CLIPBOARD_STORAGE_KEY = "shitateya.pen-cutout-clipboard.v1";
export const PEN_CUTOUT_PACK_FORMAT = "shitateya.pen-cutout-pack";
export const PEN_CUTOUT_PACK_VERSION = 1;
export const PEN_CUTOUT_HISTORY_LIMIT = 50;

export type PenCutoutImportConflictPolicy = "skip" | "overwrite" | "rename";

export const PEN_CUTOUT_CURVE_MODE_LABELS: Readonly<Record<PenCutoutCurveMode, string>> = {
  polygon: "直線（多角形パス）",
  smooth_bezier: "滑らかな曲線（ベジェ）",
};

export interface PenCutoutNormalizedPoint {
  readonly x: number;
  readonly y: number;
}

export interface PenCutoutRecipeParams {
  readonly curveMode: PenCutoutCurveMode;
  readonly invert: boolean;
  readonly featherPx: number;
  readonly expandPx: number;
  readonly closed: boolean;
  readonly points: readonly PenCutoutNormalizedPoint[];
}

export interface PenCutoutRecipe {
  readonly id: string;
  readonly label: string;
  readonly memo: string;
  readonly params: PenCutoutRecipeParams;
  readonly isBuiltIn: boolean;
  readonly favorite: boolean;
  readonly updatedAt: number;
}

export interface PenCutoutPresetStoreState {
  readonly customRecipes: readonly PenCutoutRecipe[];
  readonly favoriteIds: readonly string[];
  readonly warning: string | null;
}

export interface PenCutoutHistoryState {
  readonly past: readonly PenCutoutRecipeParams[];
  readonly future: readonly PenCutoutRecipeParams[];
}

export interface PenCutoutPackRecipeItem {
  readonly name: string;
  readonly memo: string;
  readonly curveMode: PenCutoutCurveMode;
  readonly invert: boolean;
  readonly featherPx: number;
  readonly expandPx: number;
  readonly closed: boolean;
  readonly points: readonly PenCutoutNormalizedPoint[];
  readonly favorite: boolean;
}

export interface PenCutoutPackDocument {
  readonly format: typeof PEN_CUTOUT_PACK_FORMAT;
  readonly version: typeof PEN_CUTOUT_PACK_VERSION;
  readonly recipes: readonly PenCutoutPackRecipeItem[];
}

export type SavePenCutoutRecipeResult =
  | {
      readonly ok: true;
      readonly state: PenCutoutPresetStoreState;
      readonly recipe: PenCutoutRecipe;
    }
  | { readonly ok: false; readonly error: string };

export type DeletePenCutoutRecipeResult =
  | { readonly ok: true; readonly state: PenCutoutPresetStoreState }
  | { readonly ok: false; readonly error: string };

export type ExportPenCutoutPackResult =
  | { readonly ok: true; readonly json: string; readonly count: number }
  | { readonly ok: false; readonly error: string };

export type ImportPenCutoutPackResult =
  | {
      readonly ok: true;
      readonly state: PenCutoutPresetStoreState;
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
const MAX_POINTS_PER_RECIPE = 200;

const BUILTIN_SEED: readonly Omit<PenCutoutRecipe, "favorite">[] = PEN_CUTOUT_PRESETS.map(
  (preset) => ({
    id: `builtin-${preset.id}`,
    label: preset.label,
    memo: preset.description,
    params: {
      curveMode: preset.curveMode,
      invert: false,
      featherPx: 0,
      expandPx: 0,
      closed: true,
      points: preset.points.map((pt) => ({ x: pt.x, y: pt.y })),
    },
    isBuiltIn: true,
    updatedAt: 0,
  }),
);

function isCurveModeValue(value: unknown): value is PenCutoutCurveMode {
  return value === "polygon" || value === "smooth_bezier";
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

function roundNormCoord(value: number): number {
  return Math.round(Math.max(0, Math.min(1, value)) * 10000) / 10000;
}

function sanitizePoints(raw: unknown): {
  points: PenCutoutNormalizedPoint[];
  sanitized: boolean;
} {
  if (!Array.isArray(raw)) return { points: [], sanitized: raw !== undefined };
  const points: PenCutoutNormalizedPoint[] = [];
  let sanitized = raw.length > MAX_POINTS_PER_RECIPE;
  for (const entry of raw.slice(0, MAX_POINTS_PER_RECIPE)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      sanitized = true;
      continue;
    }
    const pt = entry as Record<string, unknown>;
    if (
      typeof pt.x !== "number" ||
      !Number.isFinite(pt.x) ||
      typeof pt.y !== "number" ||
      !Number.isFinite(pt.y)
    ) {
      sanitized = true;
      continue;
    }
    const x = roundNormCoord(pt.x);
    const y = roundNormCoord(pt.y);
    if (x !== pt.x || y !== pt.y) sanitized = true;
    points.push({ x, y });
  }
  return { points, sanitized };
}

export function extractPenCutoutParams(config: PenCutoutConfig): PenCutoutRecipeParams {
  return {
    curveMode: config.curveMode,
    invert: Boolean(config.invert),
    featherPx: Math.round(config.featherPx),
    expandPx: Math.round(config.expandPx),
    closed: Boolean(config.closed),
    points: config.points.map((pt) => ({ x: roundNormCoord(pt.x), y: roundNormCoord(pt.y) })),
  };
}

export function applyPenCutoutParamsToConfig(
  current: PenCutoutConfig,
  params: PenCutoutRecipeParams,
): PenCutoutConfig {
  const safe = sanitizePenCutoutParams(params).params;
  const points: PenCutoutPoint[] = safe.points.map((pt) => ({
    id: nextPenCutoutPointId(),
    x: pt.x,
    y: pt.y,
  }));
  return {
    ...current,
    curveMode: safe.curveMode,
    invert: safe.invert,
    featherPx: safe.featherPx,
    expandPx: safe.expandPx,
    closed: safe.closed && points.length >= 3,
    points,
    presetId: null,
  };
}

export function sanitizePenCutoutParams(raw: unknown): {
  params: PenCutoutRecipeParams;
  sanitized: boolean;
} {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const modeOk = isCurveModeValue(rec.curveMode);
  const invertOk = typeof rec.invert === "boolean";
  const closedOk = typeof rec.closed === "boolean";
  const feather = clampRounded(rec.featherPx, PEN_CUTOUT_FEATHER_MIN, PEN_CUTOUT_FEATHER_MAX, 0);
  const expand = clampRounded(rec.expandPx, PEN_CUTOUT_EXPAND_MIN, PEN_CUTOUT_EXPAND_MAX, 0);
  const pts = sanitizePoints(rec.points);
  const rawClosed = closedOk ? (rec.closed as boolean) : false;
  const safeClosed = rawClosed && pts.points.length >= 3;
  return {
    params: {
      curveMode: isCurveModeValue(rec.curveMode) ? rec.curveMode : "polygon",
      invert: invertOk ? (rec.invert as boolean) : false,
      featherPx: feather.value,
      expandPx: expand.value,
      closed: safeClosed,
      points: pts.points,
    },
    sanitized:
      !modeOk ||
      !invertOk ||
      !closedOk ||
      feather.sanitized ||
      expand.sanitized ||
      pts.sanitized ||
      rawClosed !== safeClosed,
  };
}

function arePointArraysEqual(
  a: readonly PenCutoutNormalizedPoint[],
  b: readonly PenCutoutNormalizedPoint[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (Math.abs(a[i].x - b[i].x) > 1e-4 || Math.abs(a[i].y - b[i].y) > 1e-4) {
      return false;
    }
  }
  return true;
}

export function arePenCutoutParamsEqual(
  a: PenCutoutRecipeParams | null | undefined,
  b: PenCutoutRecipeParams | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    a.curveMode === b.curveMode &&
    Boolean(a.invert) === Boolean(b.invert) &&
    Math.round(a.featherPx) === Math.round(b.featherPx) &&
    Math.round(a.expandPx) === Math.round(b.expandPx) &&
    Boolean(a.closed) === Boolean(b.closed) &&
    arePointArraysEqual(a.points, b.points)
  );
}

export function countPenCutoutDiffs(
  a: PenCutoutRecipeParams | null | undefined,
  b: PenCutoutRecipeParams | null | undefined,
): number {
  if (!a || !b) return 0;
  let count = 0;
  if (a.curveMode !== b.curveMode) count += 1;
  if (Boolean(a.invert) !== Boolean(b.invert)) count += 1;
  if (Math.round(a.featherPx) !== Math.round(b.featherPx)) count += 1;
  if (Math.round(a.expandPx) !== Math.round(b.expandPx)) count += 1;
  if (Boolean(a.closed) !== Boolean(b.closed)) count += 1;
  if (!arePointArraysEqual(a.points, b.points)) count += 1;
  return count;
}

export function formatPenCutoutParamsSummary(params: PenCutoutRecipeParams): string {
  const modeLabel = params.curveMode === "smooth_bezier" ? "曲線" : "直線";
  const side = params.invert ? "外側" : "内側";
  const expand = params.expandPx > 0 ? `+${params.expandPx}` : `${params.expandPx}`;
  return `${modeLabel}・${side} / ぼかし${params.featherPx} / 拡縮${expand} / ${params.points.length}点`;
}

export function createEmptyPenCutoutPresetStore(): PenCutoutPresetStoreState {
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

export function listAllPenCutoutRecipes(
  store: PenCutoutPresetStoreState,
): readonly PenCutoutRecipe[] {
  const favSet = new Set(store.favoriteIds);
  const builtIns: PenCutoutRecipe[] = BUILTIN_SEED.map((item) => ({
    ...item,
    favorite: favSet.has(item.id),
  }));
  const customs: PenCutoutRecipe[] = store.customRecipes.map((item) => ({
    ...item,
    favorite: favSet.has(item.id) || item.favorite,
  }));
  return sortPenCutoutRecipes([...builtIns, ...customs]);
}

export function sortPenCutoutRecipes(
  recipes: readonly PenCutoutRecipe[],
): readonly PenCutoutRecipe[] {
  return [...recipes].sort((a, b) => {
    if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
    if (a.isBuiltIn !== b.isBuiltIn) return a.isBuiltIn ? -1 : 1;
    if (!a.isBuiltIn && !b.isBuiltIn && a.updatedAt !== b.updatedAt) {
      return b.updatedAt - a.updatedAt;
    }
    return a.label.localeCompare(b.label, "ja");
  });
}

export function filterPenCutoutRecipes(
  recipes: readonly PenCutoutRecipe[],
  query: string,
): readonly PenCutoutRecipe[] {
  const needle = stripControlChars(query).trim().toLowerCase();
  if (!needle) return recipes;
  return recipes.filter((recipe) => {
    const modeLabel = PEN_CUTOUT_CURVE_MODE_LABELS[recipe.params.curveMode];
    const sideLabel = recipe.params.invert ? "外側" : "内側";
    const haystack = `${recipe.label} ${recipe.memo} ${modeLabel} ${sideLabel}`.toLowerCase();
    return haystack.includes(needle);
  });
}

function generateCustomRecipeId(existing: readonly PenCutoutRecipe[]): string {
  const used = new Set(existing.map((r) => r.id));
  const base = Date.now().toString(36);
  let seq = 1;
  while (used.has(`custom-${base}-${seq}`)) {
    seq += 1;
  }
  return `custom-${base}-${seq}`;
}

function persistPresetStore(store: PenCutoutPresetStoreState): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(
      PEN_CUTOUT_PRESETS_STORAGE_KEY,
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

export function loadPenCutoutPresetStore(): PenCutoutPresetStoreState {
  const storage = getSafeStorage();
  if (!storage) return createEmptyPenCutoutPresetStore();
  let raw: string | null = null;
  try {
    raw = storage.getItem(PEN_CUTOUT_PRESETS_STORAGE_KEY);
  } catch {
    return createEmptyPenCutoutPresetStore();
  }
  if (!raw) return createEmptyPenCutoutPresetStore();
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        customRecipes: [],
        favoriteIds: [],
        warning: "保存済みレシピの形式が破損していたため、既定見本のみで復旧しました。",
      };
    }
    const rec = parsed as Record<string, unknown>;
    if (!Array.isArray(rec.customRecipes)) {
      return {
        customRecipes: [],
        favoriteIds: [],
        warning: "保存済みレシピ一覧を読み込めなかったため、既定見本のみで復旧しました。",
      };
    }
    const builtInNames = new Set(BUILTIN_SEED.map((b) => b.label));
    const customRecipes: PenCutoutRecipe[] = [];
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
      const { params } = sanitizePenCutoutParams(item.params);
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
      warning: "保存済みレシピが破損していたため、既定見本のみで復旧しました。",
    };
  }
}

export function saveCustomPenCutoutRecipe(
  store: PenCutoutPresetStoreState,
  input: { label: string; memo?: string; params: PenCutoutRecipeParams },
  now = Date.now(),
): SavePenCutoutRecipeResult {
  const { text: label } = sanitizeText(input.label, MAX_LABEL_LENGTH);
  if (!label) {
    return { ok: false, error: "レシピ名を入力してください。" };
  }
  if (BUILTIN_SEED.some((item) => item.label === label)) {
    return { ok: false, error: "既定見本と同名は使用できません。別の名前を入力してください。" };
  }
  if (store.customRecipes.length >= MAX_CUSTOM_RECIPES) {
    return { ok: false, error: `独自レシピは最大 ${MAX_CUSTOM_RECIPES}件 まで保存できます。` };
  }
  const { text: memo } = sanitizeText(input.memo ?? "", MAX_MEMO_LENGTH);
  const { params } = sanitizePenCutoutParams(input.params);
  const recipe: PenCutoutRecipe = {
    id: generateCustomRecipeId(store.customRecipes),
    label,
    memo,
    params,
    isBuiltIn: false,
    favorite: false,
    updatedAt: now,
  };
  const nextState: PenCutoutPresetStoreState = {
    customRecipes: [recipe, ...store.customRecipes],
    favoriteIds: store.favoriteIds,
    warning: null,
  };
  persistPresetStore(nextState);
  return { ok: true, state: nextState, recipe };
}

export function togglePenCutoutRecipeFavorite(
  store: PenCutoutPresetStoreState,
  recipeId: string,
): PenCutoutPresetStoreState {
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
  const nextState: PenCutoutPresetStoreState = {
    customRecipes: nextCustom,
    favoriteIds: Array.from(favSet),
    warning: null,
  };
  persistPresetStore(nextState);
  return nextState;
}

export function deleteCustomPenCutoutRecipe(
  store: PenCutoutPresetStoreState,
  recipeId: string,
): DeletePenCutoutRecipeResult {
  if (BUILTIN_SEED.some((item) => item.id === recipeId)) {
    return { ok: false, error: "既定の切り抜き見本は削除できません。" };
  }
  const exists = store.customRecipes.some((item) => item.id === recipeId);
  if (!exists) {
    return { ok: false, error: "対象の独自レシピが見つかりません。" };
  }
  const nextState: PenCutoutPresetStoreState = {
    customRecipes: store.customRecipes.filter((item) => item.id !== recipeId),
    favoriteIds: store.favoriteIds.filter((id) => id !== recipeId),
    warning: null,
  };
  persistPresetStore(nextState);
  return { ok: true, state: nextState };
}

export function savePenCutoutClipboard(params: PenCutoutRecipeParams): PenCutoutRecipeParams {
  const { params: safe } = sanitizePenCutoutParams(params);
  const storage = getSafeStorage();
  if (storage) {
    try {
      storage.setItem(PEN_CUTOUT_CLIPBOARD_STORAGE_KEY, JSON.stringify(safe));
    } catch {
      // Ignore storage errors.
    }
  }
  return safe;
}

export function loadPenCutoutClipboard(): PenCutoutRecipeParams | null {
  const storage = getSafeStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(PEN_CUTOUT_CLIPBOARD_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return sanitizePenCutoutParams(parsed).params;
  } catch {
    return null;
  }
}

export function createEmptyPenCutoutHistory(): PenCutoutHistoryState {
  return { past: [], future: [] };
}

export function pushPenCutoutHistory(
  history: PenCutoutHistoryState,
  previousParams: PenCutoutRecipeParams,
): PenCutoutHistoryState {
  const safePrev = sanitizePenCutoutParams(previousParams).params;
  const trimmedPast =
    history.past.length >= PEN_CUTOUT_HISTORY_LIMIT
      ? history.past.slice(history.past.length - PEN_CUTOUT_HISTORY_LIMIT + 1)
      : history.past;
  return {
    past: [...trimmedPast, safePrev],
    future: [],
  };
}

export function stepUndoPenCutoutHistory(
  history: PenCutoutHistoryState,
  currentParams: PenCutoutRecipeParams,
): { history: PenCutoutHistoryState; nextParams: PenCutoutRecipeParams } | null {
  if (history.past.length === 0) return null;
  const nextParams = history.past[history.past.length - 1];
  const remainingPast = history.past.slice(0, -1);
  const safeCurrent = sanitizePenCutoutParams(currentParams).params;
  const trimmedFuture =
    history.future.length >= PEN_CUTOUT_HISTORY_LIMIT
      ? history.future.slice(history.future.length - PEN_CUTOUT_HISTORY_LIMIT + 1)
      : history.future;
  return {
    history: {
      past: remainingPast,
      future: [...trimmedFuture, safeCurrent],
    },
    nextParams,
  };
}

export function stepRedoPenCutoutHistory(
  history: PenCutoutHistoryState,
  currentParams: PenCutoutRecipeParams,
): { history: PenCutoutHistoryState; nextParams: PenCutoutRecipeParams } | null {
  if (history.future.length === 0) return null;
  const nextParams = history.future[history.future.length - 1];
  const remainingFuture = history.future.slice(0, -1);
  const safeCurrent = sanitizePenCutoutParams(currentParams).params;
  const trimmedPast =
    history.past.length >= PEN_CUTOUT_HISTORY_LIMIT
      ? history.past.slice(history.past.length - PEN_CUTOUT_HISTORY_LIMIT + 1)
      : history.past;
  return {
    history: {
      past: [...trimmedPast, safeCurrent],
      future: remainingFuture,
    },
    nextParams,
  };
}

export function exportPenCutoutPackJson(
  customRecipes: readonly PenCutoutRecipe[],
): ExportPenCutoutPackResult {
  if (customRecipes.length === 0) {
    return { ok: false, error: "書き出す独自レシピがありません。先にレシピを保存してください。" };
  }
  const doc: PenCutoutPackDocument = {
    format: PEN_CUTOUT_PACK_FORMAT,
    version: PEN_CUTOUT_PACK_VERSION,
    recipes: customRecipes.map((recipe) => ({
      name: sanitizeText(recipe.label, MAX_LABEL_LENGTH).text,
      memo: sanitizeText(recipe.memo, MAX_MEMO_LENGTH).text,
      curveMode: recipe.params.curveMode,
      invert: Boolean(recipe.params.invert),
      featherPx: Math.round(recipe.params.featherPx),
      expandPx: Math.round(recipe.params.expandPx),
      closed: Boolean(recipe.params.closed),
      points: recipe.params.points.map((pt) => ({
        x: roundNormCoord(pt.x),
        y: roundNormCoord(pt.y),
      })),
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

export function importPenCutoutPackJson(
  store: PenCutoutPresetStoreState,
  jsonText: string,
  policy: PenCutoutImportConflictPolicy,
  now = Date.now(),
): ImportPenCutoutPackResult {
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
  if (doc.format !== PEN_CUTOUT_PACK_FORMAT || doc.version !== PEN_CUTOUT_PACK_VERSION) {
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
    const paramResult = sanitizePenCutoutParams(item);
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
        const recipe: PenCutoutRecipe = {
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
      const recipe: PenCutoutRecipe = {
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
    const recipe: PenCutoutRecipe = {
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

  const nextState: PenCutoutPresetStoreState = {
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

export function detectPenCutoutSensitiveLeak(text: string): readonly string[] {
  const leaks: string[] = [];
  if (/pen_pt_|recipe_|custom-|builtin-/i.test(text)) leaks.push("internal-id");
  if (/"id"\s*:/i.test(text)) leaks.push("id-field");
  if (/\/Users\/|\/home\/|[A-Za-z]:\\|file:\/\//i.test(text)) leaks.push("local-path");
  return leaks;
}
