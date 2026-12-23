import {
  CROP_ASPECT_PRESETS,
  CROP_GUIDE_OVERLAYS,
  type CropAspectPresetId,
  type CropGuideOverlay,
  type CropStraightenConfig,
  type NormalizedRect,
  type Rotate90Steps,
  STRAIGHTEN_MAX_DEG,
  STRAIGHTEN_MIN_DEG,
} from "./cropStraightenEngine";

export const CROP_STRAIGHTEN_PRESET_STORAGE_KEY = "shitateya.photo.cropStraightenRecipes.v1";
export const CROP_STRAIGHTEN_PACK_SCHEMA = "shitateya.cropStraightenRecipes.v1";
export const CROP_STRAIGHTEN_UNDO_LIMIT = 50;

const INTERNAL_ID_PREFIX = "csp_";
const MAX_NAME_LEN = 48;
const MAX_NOTE_LEN = 120;
const MIN_NORMALIZED_RECT_SIZE = 0.02;
const MIN_CUSTOM_RATIO = 0.05;
const MAX_CUSTOM_RATIO = 20;

const VALID_ASPECT_IDS = new Set<string>(CROP_ASPECT_PRESETS.map((p) => p.id));
const VALID_GUIDE_IDS = new Set<string>(CROP_GUIDE_OVERLAYS.map((g) => g.id));
const RESERVED_LABELS = new Set<string>(
  CROP_ASPECT_PRESETS.map((p) => p.label.trim().toLowerCase()),
);

/** Non-bypass core crop & straighten parameters persisted in recipes, clipboard, A/B, and undo history. */
export interface CropStraightenCoreParams {
  readonly aspectPreset: CropAspectPresetId;
  readonly customRatio?: number;
  readonly rect: NormalizedRect;
  readonly straightenDeg: number;
  readonly rotate90Steps: Rotate90Steps;
  readonly flipHorizontal: boolean;
  readonly flipVertical: boolean;
  readonly autoConstrainedInscribed: boolean;
  readonly guideOverlay: CropGuideOverlay;
}

export interface CropStraightenRecipe {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly params: CropStraightenCoreParams;
  readonly updatedAt: string;
}

export interface CropStraightenPresetStoreState {
  readonly recipes: readonly CropStraightenRecipe[];
  readonly favoriteIds: readonly string[];
}

export type CropStraightenImportDuplicatePolicy = "skip" | "overwrite" | "rename";

export interface CropStraightenSaveResult {
  readonly nextState: CropStraightenPresetStoreState;
  readonly savedRecipe: CropStraightenRecipe | null;
  readonly updatedExisting: boolean;
  readonly error: string | null;
}

export interface CropStraightenExportResult {
  readonly json: string | null;
  readonly count: number;
  readonly error: string | null;
}

export interface CropStraightenImportResult {
  readonly nextState: CropStraightenPresetStoreState;
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly adjustedCount: number;
  readonly summary: string;
  readonly error: string | null;
}

interface ExportedCropStraightenRecipe {
  readonly name: string;
  readonly note: string;
  readonly favorite: boolean;
  readonly updatedAt: string;
  readonly params: CropStraightenCoreParams;
}

interface CropStraightenPackPayload {
  readonly schema: typeof CROP_STRAIGHTEN_PACK_SCHEMA;
  readonly exportedAt: string;
  readonly recipes: readonly ExportedCropStraightenRecipe[];
}

let sharedClipboard: CropStraightenCoreParams | null = null;
let idCounter = 0;

function nextInternalId(): string {
  idCounter += 1;
  return `${INTERNAL_ID_PREFIX}${Date.now().toString(36)}_${idCounter.toString(36)}`;
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof globalThis.window !== "undefined" && globalThis.window.localStorage) {
      return globalThis.window.localStorage;
    }
    return typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

export function stripCropControlChars(input: unknown, maxLen: number): string {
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

export function extractCropStraightenParams(
  config: CropStraightenConfig,
): CropStraightenCoreParams {
  const out: CropStraightenCoreParams = {
    aspectPreset: config.aspectPreset,
    ...(config.customRatio !== undefined && Number.isFinite(config.customRatio)
      ? { customRatio: roundTo(config.customRatio, 4) }
      : {}),
    rect: {
      x: roundTo(config.rect.x, 4),
      y: roundTo(config.rect.y, 4),
      width: roundTo(config.rect.width, 4),
      height: roundTo(config.rect.height, 4),
    },
    straightenDeg: roundTo(config.straightenDeg, 1),
    rotate90Steps: config.rotate90Steps,
    flipHorizontal: Boolean(config.flipHorizontal),
    flipVertical: Boolean(config.flipVertical),
    autoConstrainedInscribed: Boolean(config.autoConstrainedInscribed),
    guideOverlay: config.guideOverlay,
  };
  return out;
}

export function cloneCropStraightenParams(
  params: CropStraightenCoreParams,
): CropStraightenCoreParams {
  return {
    aspectPreset: params.aspectPreset,
    ...(params.customRatio !== undefined ? { customRatio: params.customRatio } : {}),
    rect: {
      x: params.rect.x,
      y: params.rect.y,
      width: params.rect.width,
      height: params.rect.height,
    },
    straightenDeg: params.straightenDeg,
    rotate90Steps: params.rotate90Steps,
    flipHorizontal: params.flipHorizontal,
    flipVertical: params.flipVertical,
    autoConstrainedInscribed: params.autoConstrainedInscribed,
    guideOverlay: params.guideOverlay,
  };
}

export function applyCropStraightenCoreParams(
  base: CropStraightenConfig,
  params: CropStraightenCoreParams,
): CropStraightenConfig {
  const next: CropStraightenConfig = {
    enabled: base.enabled,
    aspectPreset: params.aspectPreset,
    rect: {
      x: params.rect.x,
      y: params.rect.y,
      width: params.rect.width,
      height: params.rect.height,
    },
    straightenDeg: params.straightenDeg,
    rotate90Steps: params.rotate90Steps,
    flipHorizontal: params.flipHorizontal,
    flipVertical: params.flipVertical,
    autoConstrainedInscribed: params.autoConstrainedInscribed,
    guideOverlay: params.guideOverlay,
  };
  if (params.customRatio !== undefined && Number.isFinite(params.customRatio)) {
    next.customRatio = params.customRatio;
  }
  return next;
}

export function sanitizeCropStraightenParamsWithStats(raw: unknown): {
  params: CropStraightenCoreParams;
  adjustedCount: number;
} {
  const obj =
    raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  let adjustedCount = 0;

  // aspectPreset
  let aspectPreset: CropAspectPresetId = "free";
  if (typeof obj.aspectPreset === "string" && VALID_ASPECT_IDS.has(obj.aspectPreset)) {
    aspectPreset = obj.aspectPreset as CropAspectPresetId;
  } else if (obj.aspectPreset !== undefined) {
    adjustedCount += 1;
  }

  // customRatio (optional)
  let customRatio: number | undefined;
  if (obj.customRatio !== undefined && obj.customRatio !== null) {
    if (typeof obj.customRatio === "number" && Number.isFinite(obj.customRatio)) {
      const clamped = Math.max(MIN_CUSTOM_RATIO, Math.min(MAX_CUSTOM_RATIO, obj.customRatio));
      const rounded = roundTo(clamped, 4);
      customRatio = rounded;
      if (clamped !== obj.customRatio || Math.abs(rounded - obj.customRatio) > 1e-4) {
        adjustedCount += 1;
      }
    } else {
      adjustedCount += 1;
    }
  }

  // rect ([0,1], minimum size guaranteed, within bounds)
  let rect: NormalizedRect = { x: 0, y: 0, width: 1, height: 1 };
  if (obj.rect && typeof obj.rect === "object" && !Array.isArray(obj.rect)) {
    const rawRect = obj.rect as Record<string, unknown>;
    const rawW = rawRect.width;
    const rawH = rawRect.height;
    const rawX = rawRect.x;
    const rawY = rawRect.y;

    let width = 1;
    if (typeof rawW === "number" && Number.isFinite(rawW)) {
      const clampedW = Math.max(MIN_NORMALIZED_RECT_SIZE, Math.min(1, rawW));
      width = roundTo(clampedW, 4);
      if (clampedW !== rawW) adjustedCount += 1;
    } else {
      adjustedCount += 1;
    }

    let height = 1;
    if (typeof rawH === "number" && Number.isFinite(rawH)) {
      const clampedH = Math.max(MIN_NORMALIZED_RECT_SIZE, Math.min(1, rawH));
      height = roundTo(clampedH, 4);
      if (clampedH !== rawH) adjustedCount += 1;
    } else {
      adjustedCount += 1;
    }

    const maxX = Math.max(0, roundTo(1 - width, 4));
    let x = 0;
    if (typeof rawX === "number" && Number.isFinite(rawX)) {
      const clampedX = Math.max(0, Math.min(maxX, rawX));
      x = roundTo(clampedX, 4);
      if (x + width > 1) x = maxX;
      if (clampedX !== rawX || (x !== rawX && Math.abs(x - rawX) > 1e-4)) {
        adjustedCount += 1;
      }
    } else {
      adjustedCount += 1;
    }

    const maxY = Math.max(0, roundTo(1 - height, 4));
    let y = 0;
    if (typeof rawY === "number" && Number.isFinite(rawY)) {
      const clampedY = Math.max(0, Math.min(maxY, rawY));
      y = roundTo(clampedY, 4);
      if (y + height > 1) y = maxY;
      if (clampedY !== rawY || (y !== rawY && Math.abs(y - rawY) > 1e-4)) {
        adjustedCount += 1;
      }
    } else {
      adjustedCount += 1;
    }

    rect = { x, y, width, height };
  } else if (obj.rect !== undefined) {
    adjustedCount += 1;
  }

  // straightenDeg ([-45, 45])
  let straightenDeg = 0;
  if (typeof obj.straightenDeg === "number" && Number.isFinite(obj.straightenDeg)) {
    const clamped = Math.max(STRAIGHTEN_MIN_DEG, Math.min(STRAIGHTEN_MAX_DEG, obj.straightenDeg));
    straightenDeg = roundTo(clamped, 1);
    if (clamped !== obj.straightenDeg || Math.abs(straightenDeg - obj.straightenDeg) > 0.05) {
      adjustedCount += 1;
    }
  } else if (obj.straightenDeg !== undefined) {
    adjustedCount += 1;
  }

  // rotate90Steps (0..3)
  let rotate90Steps: Rotate90Steps = 0;
  if (typeof obj.rotate90Steps === "number" && Number.isFinite(obj.rotate90Steps)) {
    const truncated = Math.trunc(obj.rotate90Steps);
    const normalized = (((truncated % 4) + 4) % 4) as Rotate90Steps;
    rotate90Steps = normalized;
    if (normalized !== obj.rotate90Steps) {
      adjustedCount += 1;
    }
  } else if (obj.rotate90Steps !== undefined) {
    adjustedCount += 1;
  }

  // boolean flags
  const flipHorizontal = typeof obj.flipHorizontal === "boolean" ? obj.flipHorizontal : false;
  if (obj.flipHorizontal !== undefined && typeof obj.flipHorizontal !== "boolean") {
    adjustedCount += 1;
  }

  const flipVertical = typeof obj.flipVertical === "boolean" ? obj.flipVertical : false;
  if (obj.flipVertical !== undefined && typeof obj.flipVertical !== "boolean") {
    adjustedCount += 1;
  }

  const autoConstrainedInscribed =
    typeof obj.autoConstrainedInscribed === "boolean" ? obj.autoConstrainedInscribed : true;
  if (
    obj.autoConstrainedInscribed !== undefined &&
    typeof obj.autoConstrainedInscribed !== "boolean"
  ) {
    adjustedCount += 1;
  }

  // guideOverlay
  let guideOverlay: CropGuideOverlay = "thirds";
  if (typeof obj.guideOverlay === "string" && VALID_GUIDE_IDS.has(obj.guideOverlay)) {
    guideOverlay = obj.guideOverlay as CropGuideOverlay;
  } else if (obj.guideOverlay !== undefined) {
    adjustedCount += 1;
  }

  return {
    params: {
      aspectPreset,
      ...(customRatio !== undefined ? { customRatio } : {}),
      rect,
      straightenDeg,
      rotate90Steps,
      flipHorizontal,
      flipVertical,
      autoConstrainedInscribed,
      guideOverlay,
    },
    adjustedCount,
  };
}

export function countCropStraightenParamsDiff(
  a: CropStraightenCoreParams,
  b: CropStraightenCoreParams,
): number {
  let diff = 0;
  if (a.aspectPreset !== b.aspectPreset) diff += 1;
  if ((a.customRatio ?? null) !== (b.customRatio ?? null)) {
    if (
      a.customRatio === undefined ||
      b.customRatio === undefined ||
      Math.abs(a.customRatio - b.customRatio) > 1e-4
    ) {
      diff += 1;
    }
  }
  if (
    Math.abs(a.rect.x - b.rect.x) > 1e-4 ||
    Math.abs(a.rect.y - b.rect.y) > 1e-4 ||
    Math.abs(a.rect.width - b.rect.width) > 1e-4 ||
    Math.abs(a.rect.height - b.rect.height) > 1e-4
  ) {
    diff += 1;
  }
  if (Math.abs(a.straightenDeg - b.straightenDeg) >= 0.05) diff += 1;
  if (a.rotate90Steps !== b.rotate90Steps) diff += 1;
  if (a.flipHorizontal !== b.flipHorizontal) diff += 1;
  if (a.flipVertical !== b.flipVertical) diff += 1;
  if (a.autoConstrainedInscribed !== b.autoConstrainedInscribed) diff += 1;
  if (a.guideOverlay !== b.guideOverlay) diff += 1;
  return diff;
}

export function areCropStraightenParamsEqual(
  a: CropStraightenCoreParams,
  b: CropStraightenCoreParams,
): boolean {
  return countCropStraightenParamsDiff(a, b) === 0;
}

function emptyState(): CropStraightenPresetStoreState {
  return { recipes: [], favoriteIds: [] };
}

function persistState(state: CropStraightenPresetStoreState): void {
  const storage = getSafeStorage();
  if (!storage) return;
  try {
    storage.setItem(CROP_STRAIGHTEN_PRESET_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota or restricted context errors safely.
  }
}

export function loadCropStraightenRecipes(): CropStraightenPresetStoreState {
  const storage = getSafeStorage();
  if (!storage) return emptyState();
  let raw: string | null = null;
  try {
    raw = storage.getItem(CROP_STRAIGHTEN_PRESET_STORAGE_KEY);
  } catch {
    return emptyState();
  }
  if (!raw) return emptyState();

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return emptyState();
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return emptyState();
  }
  const obj = parsed as Record<string, unknown>;
  const rawRecipes = Array.isArray(obj.recipes) ? obj.recipes : [];
  const rawFavorites = Array.isArray(obj.favoriteIds) ? obj.favoriteIds : [];

  const seenNames = new Set<string>();
  const seenIds = new Set<string>();
  const recipes: CropStraightenRecipe[] = [];

  for (const item of rawRecipes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const name = stripCropControlChars(rec.name, MAX_NAME_LEN);
    if (!name || isReservedBuiltinName(name)) continue;
    const lowerName = name.toLowerCase();
    if (seenNames.has(lowerName)) continue;

    const rawId = typeof rec.id === "string" ? rec.id.trim() : "";
    const id =
      rawId.startsWith(INTERNAL_ID_PREFIX) && !seenIds.has(rawId) ? rawId : nextInternalId();
    seenNames.add(lowerName);
    seenIds.add(id);

    const note = stripCropControlChars(rec.note, MAX_NOTE_LEN);
    const updatedAt =
      typeof rec.updatedAt === "string" && rec.updatedAt.trim().length > 0
        ? rec.updatedAt.trim()
        : new Date().toISOString();
    const { params } = sanitizeCropStraightenParamsWithStats(rec.params);
    recipes.push({ id, name, note, params, updatedAt });
  }

  const validIds = new Set(recipes.map((r) => r.id));
  const favoriteIds: string[] = [];
  const seenFav = new Set<string>();
  for (const fid of rawFavorites) {
    if (typeof fid === "string" && validIds.has(fid) && !seenFav.has(fid)) {
      favoriteIds.push(fid);
      seenFav.add(fid);
    }
  }

  return { recipes, favoriteIds };
}

export function saveCropStraightenRecipe(
  state: CropStraightenPresetStoreState,
  input: {
    readonly name: string;
    readonly note?: string;
    readonly params: CropStraightenCoreParams;
  },
): CropStraightenSaveResult {
  const name = stripCropControlChars(input.name, MAX_NAME_LEN);
  if (!name) {
    return {
      nextState: state,
      savedRecipe: null,
      updatedExisting: false,
      error: "レシピ名を入力してください。",
    };
  }
  if (isReservedBuiltinName(name)) {
    return {
      nextState: state,
      savedRecipe: null,
      updatedExisting: false,
      error: `標準の縦横比名「${name}」は予約されているため使用できません。`,
    };
  }

  const note = stripCropControlChars(input.note ?? "", MAX_NOTE_LEN);
  const { params } = sanitizeCropStraightenParamsWithStats(input.params);
  const now = new Date().toISOString();
  const lowerName = name.toLowerCase();
  const existingIdx = state.recipes.findIndex((r) => r.name.toLowerCase() === lowerName);

  let nextRecipes: CropStraightenRecipe[];
  let savedRecipe: CropStraightenRecipe;
  let updatedExisting = false;

  if (existingIdx >= 0) {
    updatedExisting = true;
    const prev = state.recipes[existingIdx];
    savedRecipe = { id: prev.id, name, note, params, updatedAt: now };
    nextRecipes = state.recipes.map((r, i) => (i === existingIdx ? savedRecipe : r));
  } else {
    savedRecipe = { id: nextInternalId(), name, note, params, updatedAt: now };
    nextRecipes = [savedRecipe, ...state.recipes];
  }

  const nextState: CropStraightenPresetStoreState = {
    recipes: nextRecipes,
    favoriteIds: state.favoriteIds,
  };
  persistState(nextState);
  return { nextState, savedRecipe, updatedExisting, error: null };
}

export function deleteCropStraightenRecipe(
  state: CropStraightenPresetStoreState,
  recipeId: string,
): CropStraightenPresetStoreState {
  const nextRecipes = state.recipes.filter((r) => r.id !== recipeId);
  if (nextRecipes.length === state.recipes.length) return state;
  const nextFavorites = state.favoriteIds.filter((id) => id !== recipeId);
  const nextState: CropStraightenPresetStoreState = {
    recipes: nextRecipes,
    favoriteIds: nextFavorites,
  };
  persistState(nextState);
  return nextState;
}

export function toggleCropStraightenFavorite(
  state: CropStraightenPresetStoreState,
  recipeId: string,
): CropStraightenPresetStoreState {
  if (!state.recipes.some((r) => r.id === recipeId)) return state;
  const exists = state.favoriteIds.includes(recipeId);
  const nextFavorites = exists
    ? state.favoriteIds.filter((id) => id !== recipeId)
    : [...state.favoriteIds, recipeId];
  const nextState: CropStraightenPresetStoreState = {
    recipes: state.recipes,
    favoriteIds: nextFavorites,
  };
  persistState(nextState);
  return nextState;
}

export function filterCropStraightenRecipes(
  state: CropStraightenPresetStoreState,
  query: string,
  favoritesOnly: boolean,
): readonly CropStraightenRecipe[] {
  const favSet = new Set(state.favoriteIds);
  const q = query.trim().toLowerCase();
  const filtered = state.recipes.filter((r) => {
    if (favoritesOnly && !favSet.has(r.id)) return false;
    if (!q) return true;
    return r.name.toLowerCase().includes(q) || r.note.toLowerCase().includes(q);
  });

  const favorites: CropStraightenRecipe[] = [];
  const others: CropStraightenRecipe[] = [];
  for (const r of filtered) {
    if (favSet.has(r.id)) favorites.push(r);
    else others.push(r);
  }
  return [...favorites, ...others];
}

export function copyCropStraightenParamsToClipboard(params: CropStraightenCoreParams): void {
  sharedClipboard = cloneCropStraightenParams(params);
}

export function readCropStraightenParamsFromClipboard(): CropStraightenCoreParams | null {
  return sharedClipboard ? cloneCropStraightenParams(sharedClipboard) : null;
}

export function clearCropStraightenParamsClipboard(): void {
  sharedClipboard = null;
}

export function exportCropStraightenPackJson(
  state: CropStraightenPresetStoreState,
): CropStraightenExportResult {
  if (state.recipes.length === 0) {
    return {
      json: null,
      count: 0,
      error: "書き出す自作構図レシピがありません。",
    };
  }
  const favSet = new Set(state.favoriteIds);
  const recipes: ExportedCropStraightenRecipe[] = state.recipes.map((r) => ({
    name: r.name,
    note: r.note,
    favorite: favSet.has(r.id),
    updatedAt: r.updatedAt,
    params: cloneCropStraightenParams(r.params),
  }));
  const payload: CropStraightenPackPayload = {
    schema: CROP_STRAIGHTEN_PACK_SCHEMA,
    exportedAt: new Date().toISOString(),
    recipes,
  };
  return {
    json: JSON.stringify(payload, null, 2),
    count: recipes.length,
    error: null,
  };
}

function buildUniqueRenamedName(baseName: string, usedLowerNames: Set<string>): string {
  for (let n = 2; n < 1000; n += 1) {
    const suffix = ` (${n})`;
    const trimmedBase = baseName.slice(0, Math.max(1, MAX_NAME_LEN - suffix.length));
    const candidate = `${trimmedBase}${suffix}`;
    if (!usedLowerNames.has(candidate.toLowerCase()) && !isReservedBuiltinName(candidate)) {
      return candidate;
    }
  }
  return `${baseName.slice(0, MAX_NAME_LEN - 4)} (x)`;
}

export function importCropStraightenPackJson(
  state: CropStraightenPresetStoreState,
  rawJson: string,
  duplicatePolicy: CropStraightenImportDuplicatePolicy,
): CropStraightenImportResult {
  const emptyResult = (error: string): CropStraightenImportResult => ({
    nextState: state,
    addedCount: 0,
    overwrittenCount: 0,
    renamedCount: 0,
    skippedCount: 0,
    adjustedCount: 0,
    summary: "",
    error,
  });

  if (!rawJson?.trim()) {
    return emptyResult("取り込む JSON を入力してください。");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return emptyResult("JSON の形式が正しくありません。");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return emptyResult("設定パックの形式が正しくありません。");
  }

  const pack = parsed as Record<string, unknown>;
  if (pack.schema !== CROP_STRAIGHTEN_PACK_SCHEMA) {
    return emptyResult("対応していない構図レシピパック形式です。");
  }
  if (!Array.isArray(pack.recipes)) {
    return emptyResult("レシピ一覧が正しく含まれていません。");
  }

  const nextRecipes = state.recipes.map((r) => ({
    ...r,
    params: cloneCropStraightenParams(r.params),
  }));
  const nextFavorites = [...state.favoriteIds];
  const favSet = new Set(nextFavorites);
  const nameToIndex = new Map<string, number>();
  const usedLowerNames = new Set<string>();
  nextRecipes.forEach((r, idx) => {
    const key = r.name.toLowerCase();
    nameToIndex.set(key, idx);
    usedLowerNames.add(key);
  });

  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let adjustedCount = 0;

  for (const item of pack.recipes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      skippedCount += 1;
      continue;
    }
    const rawEntry = item as Record<string, unknown>;
    const rawName = typeof rawEntry.name === "string" ? rawEntry.name : "";
    const name = stripCropControlChars(rawName, MAX_NAME_LEN);
    if (rawName.trim() !== name) {
      adjustedCount += 1;
    }
    if (!name || isReservedBuiltinName(name)) {
      skippedCount += 1;
      continue;
    }

    const rawNote = typeof rawEntry.note === "string" ? rawEntry.note : "";
    const note = stripCropControlChars(rawNote, MAX_NOTE_LEN);
    if (rawNote.trim() !== note) {
      adjustedCount += 1;
    }

    const { params, adjustedCount: paramAdjusted } = sanitizeCropStraightenParamsWithStats(
      rawEntry.params,
    );
    adjustedCount += paramAdjusted;

    const updatedAt =
      typeof rawEntry.updatedAt === "string" && rawEntry.updatedAt.trim().length > 0
        ? rawEntry.updatedAt.trim()
        : new Date().toISOString();
    const isFav = rawEntry.favorite === true;
    const lowerName = name.toLowerCase();
    const existingIdx = nameToIndex.get(lowerName);

    if (existingIdx !== undefined) {
      if (duplicatePolicy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (duplicatePolicy === "overwrite") {
        // Preserve existing internal id and favorite status on overwrite.
        const existing = nextRecipes[existingIdx];
        nextRecipes[existingIdx] = {
          id: existing.id,
          name: existing.name,
          note,
          params,
          updatedAt,
        };
        overwrittenCount += 1;
        continue;
      }
      const uniqueName = buildUniqueRenamedName(name, usedLowerNames);
      const id = nextInternalId();
      const newRecipe: CropStraightenRecipe = { id, name: uniqueName, note, params, updatedAt };
      nextRecipes.unshift(newRecipe);
      // Rebuild index map after unshift
      nameToIndex.clear();
      nextRecipes.forEach((r, idx) => {
        nameToIndex.set(r.name.toLowerCase(), idx);
      });
      usedLowerNames.add(uniqueName.toLowerCase());
      if (isFav && !favSet.has(id)) {
        nextFavorites.push(id);
        favSet.add(id);
      }
      renamedCount += 1;
      continue;
    }

    const id = nextInternalId();
    const newRecipe: CropStraightenRecipe = { id, name, note, params, updatedAt };
    nextRecipes.unshift(newRecipe);
    nameToIndex.clear();
    nextRecipes.forEach((r, idx) => {
      nameToIndex.set(r.name.toLowerCase(), idx);
    });
    usedLowerNames.add(lowerName);
    if (isFav && !favSet.has(id)) {
      nextFavorites.push(id);
      favSet.add(id);
    }
    addedCount += 1;
  }

  const nextState: CropStraightenPresetStoreState = {
    recipes: nextRecipes,
    favoriteIds: nextFavorites,
  };
  persistState(nextState);

  const adjustSuffix = adjustedCount > 0 ? `（安全補正 ${adjustedCount}項目）` : "";
  const summary = `追加 ${addedCount}件 / 上書き ${overwrittenCount}件 / 別名追加 ${renamedCount}件 / スキップ ${skippedCount}件${adjustSuffix}`;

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
