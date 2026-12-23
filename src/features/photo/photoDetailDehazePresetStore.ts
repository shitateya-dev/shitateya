import {
  PHOTO_DETAIL_CHROMA_NR_MAX,
  PHOTO_DETAIL_CHROMA_NR_MIN,
  PHOTO_DETAIL_CLARITY_MAX,
  PHOTO_DETAIL_CLARITY_MIN,
  PHOTO_DETAIL_DEHAZE_MAX,
  PHOTO_DETAIL_DEHAZE_MIN,
  PHOTO_DETAIL_LUMA_NR_MAX,
  PHOTO_DETAIL_LUMA_NR_MIN,
  PHOTO_DETAIL_PRESETS,
  PHOTO_DETAIL_SHARPEN_AMOUNT_MAX,
  PHOTO_DETAIL_SHARPEN_AMOUNT_MIN,
  PHOTO_DETAIL_SHARPEN_RADIUS_MAX,
  PHOTO_DETAIL_SHARPEN_RADIUS_MIN,
  PHOTO_DETAIL_SHARPEN_THRESHOLD_MAX,
  PHOTO_DETAIL_SHARPEN_THRESHOLD_MIN,
  PHOTO_DETAIL_TEXTURE_MAX,
  PHOTO_DETAIL_TEXTURE_MIN,
  type PhotoDetailDehazeSpec,
  type PhotoDetailPresetId,
} from "./photoDetailDehazeEngine";

export const PHOTO_DETAIL_PRESET_STORAGE_KEY = "shitateya.photo.detailDehazeRecipes.v1";
export const PHOTO_DETAIL_PACK_SCHEMA = "shitateya.photoDetailDehazeRecipes.v1";
export const PHOTO_DETAIL_UNDO_LIMIT = 50;

const INTERNAL_ID_PREFIX = "pdd_";
const MAX_NAME_LEN = 48;
const MAX_NOTE_LEN = 120;
const RESERVED_LABELS = new Set(PHOTO_DETAIL_PRESETS.map((p) => p.label.trim().toLowerCase()));

/** Pure 8-parameter detail/dehaze/NR core independent of `enabled` and `showBeforeOriginal`. */
export interface PhotoDetailCoreParams {
  readonly dehaze: number;
  readonly clarity: number;
  readonly texture: number;
  readonly sharpenAmount: number;
  readonly sharpenRadius: number;
  readonly sharpenThreshold: number;
  readonly lumaNoiseReduction: number;
  readonly chromaNoiseReduction: number;
}

export interface PhotoDetailRecipe {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly params: PhotoDetailCoreParams;
  readonly updatedAt: string;
}

export interface PhotoDetailPresetStoreState {
  readonly recipes: readonly PhotoDetailRecipe[];
  readonly favoriteIds: readonly string[];
}

export type PhotoDetailImportDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface PhotoDetailSaveResult {
  readonly nextState: PhotoDetailPresetStoreState;
  readonly savedRecipe: PhotoDetailRecipe | null;
  readonly updatedExisting: boolean;
  readonly error: string | null;
}

export interface PhotoDetailExportResult {
  readonly json: string | null;
  readonly count: number;
  readonly error: string | null;
}

export interface PhotoDetailImportResult {
  readonly nextState: PhotoDetailPresetStoreState;
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly adjustedCount: number;
  readonly summary: string;
  readonly error: string | null;
}

interface ExportedPhotoDetailRecipe {
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly updatedAt: string;
  readonly params: PhotoDetailCoreParams;
}

interface PhotoDetailPackPayload {
  readonly schema: typeof PHOTO_DETAIL_PACK_SCHEMA;
  readonly exportedAt: string;
  readonly recipes: readonly ExportedPhotoDetailRecipe[];
}

let sharedClipboard: PhotoDetailCoreParams | null = null;
let idCounter = 0;

function nextInternalId(): string {
  idCounter += 1;
  return `${INTERNAL_ID_PREFIX}${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

export function stripDetailControlChars(input: unknown, maxLen: number): string {
  if (typeof input !== "string") return "";
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += input[i];
    }
  }
  return out.trim().slice(0, maxLen);
}

function isReservedBuiltinName(name: string): boolean {
  return RESERVED_LABELS.has(name.trim().toLowerCase());
}

function clampRounded(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
  decimals: number,
): { value: number; adjusted: boolean } {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return { value: fallback, adjusted: value !== undefined };
  }
  const clamped = Math.max(min, Math.min(max, value));
  const factor = 10 ** decimals;
  const rounded = Math.round(clamped * factor) / factor;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  return { value: normalized, adjusted: clamped !== value || Math.abs(normalized - value) > 1e-6 };
}

export function extractPhotoDetailParams(spec: PhotoDetailDehazeSpec): PhotoDetailCoreParams {
  return {
    dehaze: Math.round(spec.dehaze),
    clarity: Math.round(spec.clarity),
    texture: Math.round(spec.texture),
    sharpenAmount: Math.round(spec.sharpenAmount),
    sharpenRadius: Math.round(spec.sharpenRadius * 10) / 10,
    sharpenThreshold: Math.round(spec.sharpenThreshold),
    lumaNoiseReduction: Math.round(spec.lumaNoiseReduction),
    chromaNoiseReduction: Math.round(spec.chromaNoiseReduction),
  };
}

export function clonePhotoDetailParams(params: PhotoDetailCoreParams): PhotoDetailCoreParams {
  return {
    dehaze: params.dehaze,
    clarity: params.clarity,
    texture: params.texture,
    sharpenAmount: params.sharpenAmount,
    sharpenRadius: params.sharpenRadius,
    sharpenThreshold: params.sharpenThreshold,
    lumaNoiseReduction: params.lumaNoiseReduction,
    chromaNoiseReduction: params.chromaNoiseReduction,
  };
}

export function sanitizePhotoDetailParamsWithStats(raw: unknown): {
  params: PhotoDetailCoreParams;
  adjustedCount: number;
} {
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const dehaze = clampRounded(obj.dehaze, PHOTO_DETAIL_DEHAZE_MIN, PHOTO_DETAIL_DEHAZE_MAX, 0, 0);
  const clarity = clampRounded(
    obj.clarity,
    PHOTO_DETAIL_CLARITY_MIN,
    PHOTO_DETAIL_CLARITY_MAX,
    0,
    0,
  );
  const texture = clampRounded(
    obj.texture,
    PHOTO_DETAIL_TEXTURE_MIN,
    PHOTO_DETAIL_TEXTURE_MAX,
    0,
    0,
  );
  const sharpenAmount = clampRounded(
    obj.sharpenAmount,
    PHOTO_DETAIL_SHARPEN_AMOUNT_MIN,
    PHOTO_DETAIL_SHARPEN_AMOUNT_MAX,
    0,
    0,
  );
  const sharpenRadius = clampRounded(
    obj.sharpenRadius,
    PHOTO_DETAIL_SHARPEN_RADIUS_MIN,
    PHOTO_DETAIL_SHARPEN_RADIUS_MAX,
    1.2,
    1,
  );
  const sharpenThreshold = clampRounded(
    obj.sharpenThreshold,
    PHOTO_DETAIL_SHARPEN_THRESHOLD_MIN,
    PHOTO_DETAIL_SHARPEN_THRESHOLD_MAX,
    0,
    0,
  );
  const lumaNoiseReduction = clampRounded(
    obj.lumaNoiseReduction,
    PHOTO_DETAIL_LUMA_NR_MIN,
    PHOTO_DETAIL_LUMA_NR_MAX,
    0,
    0,
  );
  const chromaNoiseReduction = clampRounded(
    obj.chromaNoiseReduction,
    PHOTO_DETAIL_CHROMA_NR_MIN,
    PHOTO_DETAIL_CHROMA_NR_MAX,
    0,
    0,
  );

  let adjustedCount = 0;
  for (const res of [
    dehaze,
    clarity,
    texture,
    sharpenAmount,
    sharpenRadius,
    sharpenThreshold,
    lumaNoiseReduction,
    chromaNoiseReduction,
  ]) {
    if (res.adjusted) adjustedCount += 1;
  }

  return {
    params: {
      dehaze: dehaze.value,
      clarity: clarity.value,
      texture: texture.value,
      sharpenAmount: sharpenAmount.value,
      sharpenRadius: sharpenRadius.value,
      sharpenThreshold: sharpenThreshold.value,
      lumaNoiseReduction: lumaNoiseReduction.value,
      chromaNoiseReduction: chromaNoiseReduction.value,
    },
    adjustedCount,
  };
}

export function countPhotoDetailParamsDiff(
  a: PhotoDetailCoreParams,
  b: PhotoDetailCoreParams,
): number {
  let diff = 0;
  if (Math.round(a.dehaze) !== Math.round(b.dehaze)) diff += 1;
  if (Math.round(a.clarity) !== Math.round(b.clarity)) diff += 1;
  if (Math.round(a.texture) !== Math.round(b.texture)) diff += 1;
  if (Math.round(a.sharpenAmount) !== Math.round(b.sharpenAmount)) diff += 1;
  if (Math.abs(a.sharpenRadius - b.sharpenRadius) >= 0.05) diff += 1;
  if (Math.round(a.sharpenThreshold) !== Math.round(b.sharpenThreshold)) diff += 1;
  if (Math.round(a.lumaNoiseReduction) !== Math.round(b.lumaNoiseReduction)) diff += 1;
  if (Math.round(a.chromaNoiseReduction) !== Math.round(b.chromaNoiseReduction)) diff += 1;
  return diff;
}

export function arePhotoDetailParamsEqual(
  a: PhotoDetailCoreParams,
  b: PhotoDetailCoreParams,
): boolean {
  return countPhotoDetailParamsDiff(a, b) === 0;
}

/**
 * Strictly checks whether the 8 numeric parameters match one of the 5 built-in presets
 * so highlights stay accurate across manual edits, custom apply, paste, A/B, and Undo/Redo.
 */
export function detectActivePhotoDetailPresetId(
  params: PhotoDetailCoreParams,
): PhotoDetailPresetId | null {
  for (const preset of PHOTO_DETAIL_PRESETS) {
    if (arePhotoDetailParamsEqual(params, preset.params)) {
      return preset.id;
    }
  }
  return null;
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

export function createEmptyPhotoDetailPresetStore(): PhotoDetailPresetStoreState {
  return { recipes: [], favoriteIds: [] };
}

export function loadPhotoDetailRecipes(): PhotoDetailPresetStoreState {
  const storage = getSafeStorage();
  if (!storage) return createEmptyPhotoDetailPresetStore();
  try {
    const rawText = storage.getItem(PHOTO_DETAIL_PRESET_STORAGE_KEY);
    if (!rawText) return createEmptyPhotoDetailPresetStore();
    const parsed = JSON.parse(rawText) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.recipes)) {
      return createEmptyPhotoDetailPresetStore();
    }
    const recipes: PhotoDetailRecipe[] = [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    for (const item of parsed.recipes) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const name = stripDetailControlChars(entry.name, MAX_NAME_LEN);
      if (!name || isReservedBuiltinName(name)) continue;
      const lowerName = name.toLowerCase();
      if (seenNames.has(lowerName)) continue;
      const rawId =
        typeof entry.id === "string" && entry.id.trim() ? entry.id.trim() : nextInternalId();
      const id = seenIds.has(rawId) ? nextInternalId() : rawId;
      seenIds.add(id);
      seenNames.add(lowerName);
      const { params } = sanitizePhotoDetailParamsWithStats(entry.params);
      recipes.push({
        id,
        name,
        note: stripDetailControlChars(entry.note, MAX_NOTE_LEN),
        params,
        updatedAt:
          typeof entry.updatedAt === "string" && entry.updatedAt
            ? entry.updatedAt
            : new Date().toISOString(),
      });
    }
    const rawFavs = Array.isArray(parsed.favoriteIds) ? parsed.favoriteIds : [];
    const favoriteIds = Array.from(
      new Set(rawFavs.filter((fid): fid is string => typeof fid === "string" && seenIds.has(fid))),
    );
    return { recipes, favoriteIds };
  } catch {
    return createEmptyPhotoDetailPresetStore();
  }
}

export function persistPhotoDetailRecipes(state: PhotoDetailPresetStoreState): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    const validIds = new Set(state.recipes.map((r) => r.id));
    const cleanState: PhotoDetailPresetStoreState = {
      recipes: state.recipes.map((r) => ({
        id: r.id,
        name: r.name,
        note: r.note,
        params: clonePhotoDetailParams(r.params),
        updatedAt: r.updatedAt,
      })),
      favoriteIds: state.favoriteIds.filter((id) => validIds.has(id)),
    };
    storage.setItem(PHOTO_DETAIL_PRESET_STORAGE_KEY, JSON.stringify(cleanState));
  } catch {
    // Ignore storage quota / privacy mode write errors gracefully
  }
}

export function savePhotoDetailRecipe(
  state: PhotoDetailPresetStoreState,
  input: { name: string; note: string; params: PhotoDetailCoreParams },
): PhotoDetailSaveResult {
  const name = stripDetailControlChars(input.name, MAX_NAME_LEN);
  if (!name) {
    return {
      nextState: state,
      savedRecipe: null,
      updatedExisting: false,
      error: "保存するレシピ名を入力してください。",
    };
  }
  if (isReservedBuiltinName(name)) {
    return {
      nextState: state,
      savedRecipe: null,
      updatedExisting: false,
      error: "標準の5種の見本名は予約されているため上書きできません。",
    };
  }
  const note = stripDetailControlChars(input.note, MAX_NOTE_LEN);
  const { params } = sanitizePhotoDetailParamsWithStats(input.params);
  const nowIso = new Date().toISOString();
  const existingIdx = state.recipes.findIndex((r) => r.name.toLowerCase() === name.toLowerCase());

  if (existingIdx >= 0) {
    const existing = state.recipes[existingIdx];
    const updated: PhotoDetailRecipe = {
      ...existing,
      name,
      note,
      params,
      updatedAt: nowIso,
    };
    const nextRecipes = state.recipes.slice();
    nextRecipes[existingIdx] = updated;
    const nextState: PhotoDetailPresetStoreState = {
      recipes: nextRecipes,
      favoriteIds: state.favoriteIds,
    };
    persistPhotoDetailRecipes(nextState);
    return { nextState, savedRecipe: updated, updatedExisting: true, error: null };
  }

  const created: PhotoDetailRecipe = {
    id: nextInternalId(),
    name,
    note,
    params,
    updatedAt: nowIso,
  };
  const nextState: PhotoDetailPresetStoreState = {
    recipes: [created, ...state.recipes],
    favoriteIds: state.favoriteIds,
  };
  persistPhotoDetailRecipes(nextState);
  return { nextState, savedRecipe: created, updatedExisting: false, error: null };
}

export function togglePhotoDetailFavorite(
  state: PhotoDetailPresetStoreState,
  recipeId: string,
): PhotoDetailPresetStoreState {
  if (!state.recipes.some((r) => r.id === recipeId)) return state;
  const isFav = state.favoriteIds.includes(recipeId);
  const nextFavs = isFav
    ? state.favoriteIds.filter((id) => id !== recipeId)
    : [...state.favoriteIds, recipeId];
  const nextState: PhotoDetailPresetStoreState = {
    recipes: state.recipes,
    favoriteIds: nextFavs,
  };
  persistPhotoDetailRecipes(nextState);
  return nextState;
}

export function deletePhotoDetailRecipe(
  state: PhotoDetailPresetStoreState,
  recipeId: string,
): PhotoDetailPresetStoreState {
  const target = state.recipes.find((r) => r.id === recipeId);
  if (!target || isReservedBuiltinName(target.name)) return state;
  const nextState: PhotoDetailPresetStoreState = {
    recipes: state.recipes.filter((r) => r.id !== recipeId),
    favoriteIds: state.favoriteIds.filter((id) => id !== recipeId),
  };
  persistPhotoDetailRecipes(nextState);
  return nextState;
}

export function filterPhotoDetailRecipes(
  state: PhotoDetailPresetStoreState,
  query: string,
  favoritesOnly: boolean,
): readonly PhotoDetailRecipe[] {
  const favSet = new Set(state.favoriteIds);
  const q = query.trim().toLowerCase();
  const filtered = state.recipes.filter((recipe) => {
    if (favoritesOnly && !favSet.has(recipe.id)) return false;
    if (!q) return true;
    return recipe.name.toLowerCase().includes(q) || recipe.note.toLowerCase().includes(q);
  });
  return filtered.sort((a, b) => {
    const fa = favSet.has(a.id) ? 0 : 1;
    const fb = favSet.has(b.id) ? 0 : 1;
    if (fa !== fb) return fa - fb;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function copyPhotoDetailParamsToClipboard(
  params: PhotoDetailCoreParams,
): PhotoDetailCoreParams {
  const cloned = clonePhotoDetailParams(params);
  sharedClipboard = cloned;
  return cloned;
}

export function readPhotoDetailParamsFromClipboard(): PhotoDetailCoreParams | null {
  return sharedClipboard ? clonePhotoDetailParams(sharedClipboard) : null;
}

export function clearPhotoDetailClipboard(): void {
  sharedClipboard = null;
}

export function exportPhotoDetailPackJson(
  state: PhotoDetailPresetStoreState,
): PhotoDetailExportResult {
  if (state.recipes.length === 0) {
    return {
      json: null,
      count: 0,
      error: "書き出せる自作質感レシピがありません。",
    };
  }
  const favSet = new Set(state.favoriteIds);
  const payload: PhotoDetailPackPayload = {
    schema: PHOTO_DETAIL_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    recipes: state.recipes.map((recipe) => ({
      name: recipe.name,
      note: recipe.note,
      favorite: favSet.has(recipe.id),
      updatedAt: recipe.updatedAt,
      params: clonePhotoDetailParams(recipe.params),
    })),
  };
  return {
    json: JSON.stringify(payload, null, 2),
    count: payload.recipes.length,
    error: null,
  };
}

function makeUniqueRecipeName(baseName: string, usedLower: Set<string>): string {
  const cleanBase = baseName.slice(0, MAX_NAME_LEN - 6).trim() || "レシピ";
  let n = 2;
  while (n < 1000) {
    const candidate = `${cleanBase} (${n})`.slice(0, MAX_NAME_LEN);
    if (!usedLower.has(candidate.toLowerCase()) && !isReservedBuiltinName(candidate)) {
      return candidate;
    }
    n += 1;
  }
  return `${cleanBase} (${Date.now().toString(36).slice(-3)})`;
}

export function importPhotoDetailPackJson(
  state: PhotoDetailPresetStoreState,
  jsonText: string,
  policy: PhotoDetailImportDuplicatePolicy,
): PhotoDetailImportResult {
  const trimmed = jsonText.trim();
  if (!trimmed) {
    return {
      nextState: state,
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      adjustedCount: 0,
      summary: "",
      error: "取り込む共有 JSON を入力してください。",
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      nextState: state,
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      adjustedCount: 0,
      summary: "",
      error: "JSON の形式が壊れているため取り込めませんでした。",
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      nextState: state,
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      adjustedCount: 0,
      summary: "",
      error: "共有パックの構造が正しくありません。",
    };
  }

  const pack = parsed as Record<string, unknown>;
  if (pack.schema !== PHOTO_DETAIL_PACK_SCHEMA) {
    return {
      nextState: state,
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      adjustedCount: 0,
      summary: "",
      error: "対応していない共有パック形式です。",
    };
  }

  if (!Array.isArray(pack.recipes) || pack.recipes.length === 0) {
    return {
      nextState: state,
      addedCount: 0,
      overwrittenCount: 0,
      renamedCount: 0,
      skippedCount: 0,
      adjustedCount: 0,
      summary: "",
      error: "取り込める質感レシピが含まれていません。",
    };
  }

  const nextRecipes = state.recipes.slice();
  const nextFavSet = new Set(state.favoriteIds);
  const usedLower = new Set(nextRecipes.map((r) => r.name.toLowerCase()));

  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let adjustedCount = 0;

  for (const rawItem of pack.recipes) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      skippedCount += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const rawName = stripDetailControlChars(item.name, MAX_NAME_LEN);
    if (!rawName) {
      skippedCount += 1;
      continue;
    }
    if (typeof item.name === "string" && rawName !== item.name.trim()) {
      adjustedCount += 1;
    }
    const note = stripDetailControlChars(item.note, MAX_NOTE_LEN);
    if (typeof item.note === "string" && note !== item.note.trim()) {
      adjustedCount += 1;
    }

    const sanitized = sanitizePhotoDetailParamsWithStats(item.params);
    adjustedCount += sanitized.adjustedCount;
    const isIncomingFav = item.favorite === true;
    const updatedAt =
      typeof item.updatedAt === "string" && item.updatedAt
        ? item.updatedAt
        : new Date().toISOString();

    if (isReservedBuiltinName(rawName)) {
      if (policy === "rename") {
        const uniqueName = makeUniqueRecipeName(rawName, usedLower);
        const created: PhotoDetailRecipe = {
          id: nextInternalId(),
          name: uniqueName,
          note,
          params: sanitized.params,
          updatedAt,
        };
        nextRecipes.unshift(created);
        usedLower.add(uniqueName.toLowerCase());
        if (isIncomingFav) nextFavSet.add(created.id);
        renamedCount += 1;
      } else {
        skippedCount += 1;
      }
      continue;
    }

    const existingIdx = nextRecipes.findIndex(
      (r) => r.name.toLowerCase() === rawName.toLowerCase(),
    );
    if (existingIdx >= 0) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        const existing = nextRecipes[existingIdx];
        // Preserve existing internal ID and favorite flag on overwrite
        nextRecipes[existingIdx] = {
          ...existing,
          name: rawName,
          note,
          params: sanitized.params,
          updatedAt,
        };
        overwrittenCount += 1;
        continue;
      }
      const uniqueName = makeUniqueRecipeName(rawName, usedLower);
      const created: PhotoDetailRecipe = {
        id: nextInternalId(),
        name: uniqueName,
        note,
        params: sanitized.params,
        updatedAt,
      };
      nextRecipes.unshift(created);
      usedLower.add(uniqueName.toLowerCase());
      if (isIncomingFav) nextFavSet.add(created.id);
      renamedCount += 1;
      continue;
    }

    const created: PhotoDetailRecipe = {
      id: nextInternalId(),
      name: rawName,
      note,
      params: sanitized.params,
      updatedAt,
    };
    nextRecipes.unshift(created);
    usedLower.add(rawName.toLowerCase());
    if (isIncomingFav) nextFavSet.add(created.id);
    addedCount += 1;
  }

  const nextState: PhotoDetailPresetStoreState = {
    recipes: nextRecipes,
    favoriteIds: Array.from(nextFavSet),
  };
  persistPhotoDetailRecipes(nextState);

  const parts: string[] = [];
  if (addedCount > 0) parts.push(`追加 ${addedCount}件`);
  if (overwrittenCount > 0) parts.push(`上書き ${overwrittenCount}件`);
  if (renamedCount > 0) parts.push(`別名追加 ${renamedCount}件`);
  if (skippedCount > 0) parts.push(`スキップ ${skippedCount}件`);
  if (adjustedCount > 0) parts.push(`値補正 ${adjustedCount}箇所`);
  const summary = parts.length > 0 ? `取り込み完了: ${parts.join("・")}` : "取り込み対象なし";

  return {
    nextState,
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    adjustedCount,
    summary,
    error: null,
  };
}
