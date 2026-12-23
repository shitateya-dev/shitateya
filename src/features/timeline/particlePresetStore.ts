import { useSyncExternalStore } from "react";
import {
  isStrictParticleHexColor,
  MAX_PARTICLE_DENSITY,
  normalizeParticleHexColor,
  type ParticleDensityOverrideSpec,
  type ParticleKind,
  type ParticleLayerDepth,
  type ParticleLayerSpec,
} from "./particleMath";

export const PARTICLE_PRESET_STORAGE_KEY = "shitateya.timeline.particleRecipes.v1";
export const PARTICLE_PRESET_PACK_SCHEMA = "shitateya.particle-recipes";
export const PARTICLE_RECIPE_NAME_MAX = 60;
export const PARTICLE_RECIPE_NOTE_MAX = 200;

export type ParticleRecipeConflictPolicy = "skip" | "overwrite" | "rename";

/** Relative-time density override without internal IDs (safe for recipes & JSON export). */
export interface ParticleRecipeOverrideSpec {
  readonly offsetStartMs: number;
  readonly offsetEndMs: number;
  readonly density: number;
}

export interface ParticleRecipeParams {
  readonly kind: ParticleKind;
  readonly depth: ParticleLayerDepth;
  readonly seed: number;
  readonly density: number;
  readonly angleDeg: number;
  readonly windSpeed: number;
  readonly sizePx: number;
  readonly speed: number;
  readonly opacity: number;
  readonly colorHex: string;
  readonly densityOverrides: readonly ParticleRecipeOverrideSpec[];
}

export interface ParticleRecipe {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly params: ParticleRecipeParams;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ParticlePresetStoreSnapshot {
  readonly recipes: readonly ParticleRecipe[];
  readonly favoriteIds: readonly string[];
  readonly clipboard: ParticleRecipeParams | null;
}

export interface SaveParticleRecipeResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly recipe?: ParticleRecipe;
}

export interface ExportParticleRecipesResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly json: string;
  readonly count: number;
}

export interface ImportParticleRecipesResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly summary: string;
  readonly recipes: readonly ParticleRecipe[];
  readonly favoriteIds: readonly string[];
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly invalidCount: number;
  readonly sanitizedCount: number;
  readonly defaultConflictCount: number;
}

function defaultColorForKind(kind: ParticleKind): string {
  return kind === "confetti" ? "#fbbf24" : "#bae6fd";
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function stripControlChars(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      if (code === 0x09 || code === 0x0a || code === 0x0d) {
        out += " ";
      }
      continue;
    }
    out += raw[i];
  }
  return out;
}

export function sanitizeParticleRecipeText(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw).trim().slice(0, maxLength);
}

export function normalizeParticleRecipeNameKey(name: string): string {
  return sanitizeParticleRecipeText(name, PARTICLE_RECIPE_NAME_MAX).toLocaleLowerCase("ja-JP");
}

const RESERVED_PRESET_NAME_KEYS = new Set<string>(
  ["雨", "紙吹雪"].map((name) => normalizeParticleRecipeNameKey(name)),
);

export function isReservedParticlePresetName(name: string): boolean {
  const key = normalizeParticleRecipeNameKey(name);
  return key.length > 0 && RESERVED_PRESET_NAME_KEYS.has(key);
}

let idCounter = 1;

function mintRecipeId(): string {
  idCounter += 1;
  return `pr-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

function buildUniqueRecipeName(baseName: string, usedKeys: ReadonlySet<string>): string {
  const trimmedBase =
    sanitizeParticleRecipeText(baseName, PARTICLE_RECIPE_NAME_MAX - 8) || "自作演出";
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${trimmedBase} (${i})`.slice(0, PARTICLE_RECIPE_NAME_MAX);
    const key = normalizeParticleRecipeNameKey(candidate);
    if (!usedKeys.has(key) && !RESERVED_PRESET_NAME_KEYS.has(key)) {
      return candidate;
    }
  }
  return `${trimmedBase} (${Date.now().toString(36)})`.slice(0, PARTICLE_RECIPE_NAME_MAX);
}

export function cloneParticleRecipeParams(params: ParticleRecipeParams): ParticleRecipeParams {
  return {
    ...params,
    densityOverrides: params.densityOverrides.map((ov) => ({
      offsetStartMs: ov.offsetStartMs,
      offsetEndMs: ov.offsetEndMs,
      density: ov.density,
    })),
  };
}

export function extractParticleRecipeParams(layer: ParticleLayerSpec): ParticleRecipeParams {
  const kind: ParticleKind = layer.kind === "confetti" ? "confetti" : "rain";
  const depth: ParticleLayerDepth = layer.depth === "behind" ? "behind" : "front";
  const baseStart = Math.max(0, Math.round(layer.startMs));
  const durationMs = Math.max(100, Math.round(layer.durationMs));
  const overrides: ParticleRecipeOverrideSpec[] = [];

  for (const ov of layer.densityOverrides) {
    const relStart = Math.max(0, Math.round(ov.startMs - baseStart));
    const relEnd = Math.min(durationMs, Math.round(ov.endMs - baseStart));
    if (relStart >= durationMs || relEnd <= relStart) continue;
    overrides.push({
      offsetStartMs: relStart,
      offsetEndMs: relEnd,
      density: Math.round(clamp(ov.density, 0, MAX_PARTICLE_DENSITY)),
    });
  }

  overrides.sort((a, b) => a.offsetStartMs - b.offsetStartMs || a.offsetEndMs - b.offsetEndMs);

  return {
    kind,
    depth,
    seed: Math.max(0, Math.round(layer.seed)) >>> 0,
    density: Math.round(clamp(layer.density, 0, MAX_PARTICLE_DENSITY)),
    angleDeg: clamp(layer.angleDeg, -75, 75),
    windSpeed: clamp(layer.windSpeed, -2, 2),
    sizePx: clamp(layer.sizePx, 1, 120),
    speed: clamp(layer.speed, 0.05, 6),
    opacity: clamp(layer.opacity, 0, 1),
    colorHex: normalizeParticleHexColor(layer.colorHex, defaultColorForKind(kind)),
    densityOverrides: overrides,
  };
}

/**
 * Converts recipe-relative overrides to absolute timestamps clamped strictly to
 * `[layerStartMs, layerStartMs + layerDurationMs]`. Intervals that fall entirely
 * outside a shorter target layer (or collapse to zero length) are safely dropped.
 */
export function materializeOverridesForLayer(
  params: ParticleRecipeParams,
  layerStartMs: number,
  layerDurationMs: number,
  mintOverrideId: () => string,
): ParticleDensityOverrideSpec[] {
  const safeStart = Math.max(0, Math.round(layerStartMs));
  const safeDuration = Math.max(100, Math.round(layerDurationMs));
  const out: ParticleDensityOverrideSpec[] = [];

  for (const ov of params.densityOverrides) {
    if (!Number.isFinite(ov.offsetStartMs) || !Number.isFinite(ov.offsetEndMs)) continue;
    const relStart = Math.max(0, Math.round(ov.offsetStartMs));
    const relEnd = Math.min(safeDuration, Math.round(ov.offsetEndMs));
    if (relStart >= safeDuration || relEnd <= relStart) continue;
    out.push({
      id: mintOverrideId(),
      startMs: safeStart + relStart,
      endMs: safeStart + relEnd,
      density: Math.round(clamp(ov.density, 0, MAX_PARTICLE_DENSITY)),
    });
  }

  return out.sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
}

function sanitizeImportedParams(rawParams: unknown): {
  readonly ok: boolean;
  readonly params?: ParticleRecipeParams;
  readonly sanitized: boolean;
} {
  if (!rawParams || typeof rawParams !== "object" || Array.isArray(rawParams)) {
    return { ok: false, sanitized: false };
  }
  const src = rawParams as Record<string, unknown>;
  if (src.kind !== "rain" && src.kind !== "confetti") {
    return { ok: false, sanitized: false };
  }
  const kind: ParticleKind = src.kind;
  let sanitized = false;

  let depth: ParticleLayerDepth = "front";
  if (src.depth === "behind" || src.depth === "front") {
    depth = src.depth;
  } else if (src.depth !== undefined) {
    sanitized = true;
    depth = "front";
  }

  const readClamped = (raw: unknown, fallback: number, min: number, max: number): number => {
    if (raw === undefined) return fallback;
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
      sanitized = true;
      return fallback;
    }
    if (raw < min || raw > max) {
      sanitized = true;
      return Math.max(min, Math.min(max, raw));
    }
    return raw;
  };

  let colorHex = defaultColorForKind(kind);
  if (src.colorHex !== undefined) {
    if (!isStrictParticleHexColor(src.colorHex)) {
      sanitized = true;
    } else {
      const normalized = normalizeParticleHexColor(
        src.colorHex as string,
        defaultColorForKind(kind),
      );
      if (normalized !== (src.colorHex as string).trim().toLowerCase()) {
        sanitized = true;
      }
      colorHex = normalized;
    }
  }

  const rawSeed = readClamped(src.seed, kind === "confetti" ? 100 : 42, 0, 0xffffffff);
  const densityOverrides: ParticleRecipeOverrideSpec[] = [];
  if (src.densityOverrides !== undefined) {
    if (!Array.isArray(src.densityOverrides)) {
      sanitized = true;
    } else {
      for (const rawOv of src.densityOverrides) {
        if (!rawOv || typeof rawOv !== "object" || Array.isArray(rawOv)) {
          sanitized = true;
          continue;
        }
        const ovRec = rawOv as Record<string, unknown>;
        const startRaw = ovRec.offsetStartMs;
        const endRaw = ovRec.offsetEndMs;
        if (
          typeof startRaw !== "number" ||
          !Number.isFinite(startRaw) ||
          typeof endRaw !== "number" ||
          !Number.isFinite(endRaw)
        ) {
          sanitized = true;
          continue;
        }
        const relStart = Math.max(0, Math.round(startRaw));
        const relEnd = Math.round(endRaw);
        if (startRaw < 0) sanitized = true;
        if (relEnd <= relStart) {
          sanitized = true;
          continue;
        }
        const density = Math.round(readClamped(ovRec.density, 80, 0, MAX_PARTICLE_DENSITY));
        densityOverrides.push({
          offsetStartMs: relStart,
          offsetEndMs: relEnd,
          density,
        });
      }
    }
  }

  densityOverrides.sort(
    (a, b) => a.offsetStartMs - b.offsetStartMs || a.offsetEndMs - b.offsetEndMs,
  );

  return {
    ok: true,
    params: {
      kind,
      depth,
      seed: Math.max(0, Math.round(rawSeed)) >>> 0,
      density: Math.round(
        readClamped(src.density, kind === "confetti" ? 45 : 80, 0, MAX_PARTICLE_DENSITY),
      ),
      angleDeg: readClamped(src.angleDeg, kind === "confetti" ? 8 : 14, -75, 75),
      windSpeed: readClamped(src.windSpeed, kind === "confetti" ? 0.15 : 0.1, -2, 2),
      sizePx: readClamped(src.sizePx, kind === "confetti" ? 14 : 18, 1, 120),
      speed: readClamped(src.speed, kind === "confetti" ? 0.42 : 1.25, 0.05, 6),
      opacity: readClamped(src.opacity, kind === "confetti" ? 0.92 : 0.85, 0, 1),
      colorHex,
      densityOverrides,
    },
    sanitized,
  };
}

function resolveStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to sessionStorage
  }
  try {
    if (typeof globalThis.sessionStorage !== "undefined" && globalThis.sessionStorage) {
      return globalThis.sessionStorage;
    }
  } catch {
    // Ignore restricted environments
  }
  return null;
}

function readPersistedState(): {
  recipes: readonly ParticleRecipe[];
  favoriteIds: readonly string[];
} {
  const storage = resolveStorage();
  if (!storage) return { recipes: [], favoriteIds: [] };
  try {
    const raw = storage.getItem(PARTICLE_PRESET_STORAGE_KEY);
    if (!raw) return { recipes: [], favoriteIds: [] };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { recipes: [], favoriteIds: [] };
    }
    const record = parsed as Record<string, unknown>;
    const rawRecipes = Array.isArray(record.recipes) ? record.recipes : [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const recipes: ParticleRecipe[] = [];
    const nowIso = new Date().toISOString();

    for (const item of rawRecipes) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const name = sanitizeParticleRecipeText(entry.name, PARTICLE_RECIPE_NAME_MAX);
      const nameKey = normalizeParticleRecipeNameKey(name);
      if (!name || !nameKey || RESERVED_PRESET_NAME_KEYS.has(nameKey) || seenNames.has(nameKey)) {
        continue;
      }
      const checked = sanitizeImportedParams(entry.params);
      if (!checked.ok || !checked.params) continue;
      const rawId =
        typeof entry.id === "string" && entry.id.trim().length > 0
          ? entry.id.trim()
          : mintRecipeId();
      const id = seenIds.has(rawId) ? mintRecipeId() : rawId;
      seenIds.add(id);
      seenNames.add(nameKey);
      recipes.push({
        id,
        name,
        note: sanitizeParticleRecipeText(entry.note, PARTICLE_RECIPE_NOTE_MAX),
        params: checked.params,
        createdAt: typeof entry.createdAt === "string" ? entry.createdAt : nowIso,
        updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : nowIso,
      });
    }

    const validIds = new Set(recipes.map((r) => r.id));
    const favSet = new Set<string>();
    const rawFavs = Array.isArray(record.favoriteIds) ? record.favoriteIds : [];
    for (const favId of rawFavs) {
      if (typeof favId === "string" && validIds.has(favId)) {
        favSet.add(favId);
      }
    }

    return { recipes, favoriteIds: [...favSet] };
  } catch {
    return { recipes: [], favoriteIds: [] };
  }
}

function writePersistedState(snapshot: ParticlePresetStoreSnapshot): void {
  const storage = resolveStorage();
  if (!storage) return;
  try {
    storage.setItem(
      PARTICLE_PRESET_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        recipes: snapshot.recipes,
        favoriteIds: snapshot.favoriteIds,
      }),
    );
  } catch {
    // Ignore storage quota or private mode errors
  }
}

function clearPersistedState(): void {
  const storage = resolveStorage();
  if (!storage) return;
  try {
    storage.removeItem(PARTICLE_PRESET_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function filterAndSortParticleRecipes(
  recipes: readonly ParticleRecipe[],
  favoriteIds: readonly string[],
  query: string,
  favoritesOnly = false,
): ParticleRecipe[] {
  const favSet = new Set(favoriteIds);
  const needle = query.trim().toLocaleLowerCase("ja-JP");

  const filtered = recipes.filter((recipe) => {
    if (favoritesOnly && !favSet.has(recipe.id)) return false;
    if (!needle) return true;
    const kindLabel = recipe.params.kind === "rain" ? "雨" : "紙吹雪";
    const depthLabel = recipe.params.depth === "behind" ? "奥 背面" : "手前 前面";
    const haystack = [recipe.name, recipe.note, recipe.params.colorHex, kindLabel, depthLabel]
      .join(" ")
      .toLocaleLowerCase("ja-JP");
    return haystack.includes(needle);
  });

  return [...filtered].sort((a, b) => {
    const aFav = favSet.has(a.id) ? 0 : 1;
    const bFav = favSet.has(b.id) ? 0 : 1;
    return aFav - bFav;
  });
}

export function exportParticleRecipesToJson(
  recipes: readonly ParticleRecipe[],
  favoriteIds: readonly string[],
): ExportParticleRecipesResult {
  if (recipes.length === 0) {
    return {
      ok: false,
      error: "書き出す自作レシピがありません。",
      json: "",
      count: 0,
    };
  }
  const favSet = new Set(favoriteIds);
  const payload = {
    schema: PARTICLE_PRESET_PACK_SCHEMA,
    version: 1,
    exportedAt: new Date().toISOString(),
    recipes: recipes.map((recipe) => ({
      name: recipe.name,
      note: recipe.note,
      favorite: favSet.has(recipe.id),
      params: cloneParticleRecipeParams(recipe.params),
    })),
  };
  return {
    ok: true,
    json: JSON.stringify(payload, null, 2),
    count: recipes.length,
  };
}

export function importParticleRecipesFromJson(
  rawJson: string,
  existingRecipes: readonly ParticleRecipe[],
  existingFavoriteIds: readonly string[],
  policy: ParticleRecipeConflictPolicy,
): ImportParticleRecipesResult {
  const baseFail = (error: string): ImportParticleRecipesResult => ({
    ok: false,
    error,
    summary: error,
    recipes: existingRecipes,
    favoriteIds: existingFavoriteIds,
    addedCount: 0,
    overwrittenCount: 0,
    renamedCount: 0,
    skippedCount: 0,
    invalidCount: 0,
    sanitizedCount: 0,
    defaultConflictCount: 0,
  });

  const trimmed = rawJson.trim();
  if (!trimmed) {
    return baseFail("取り込むレシピデータを入力してください。");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return baseFail("レシピデータの形式を読み取れませんでした（JSON が破損しています）。");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return baseFail("レシピデータの形式が正しくありません。");
  }

  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.recipes)) {
    return baseFail("レシピデータにレシピ一覧が含まれていません。");
  }
  if (record.recipes.length === 0) {
    return baseFail("レシピ一覧が空のため、取り込みできる項目がありません。");
  }

  const nextRecipes: ParticleRecipe[] = [...existingRecipes];
  const nextFavSet = new Set(
    existingFavoriteIds.filter((id) => nextRecipes.some((r) => r.id === id)),
  );
  const indexByNameKey = new Map<string, number>();
  nextRecipes.forEach((recipe, idx) => {
    indexByNameKey.set(normalizeParticleRecipeNameKey(recipe.name), idx);
  });
  const usedNameKeys = new Set<string>(indexByNameKey.keys());

  let addedCount = 0;
  let overwrittenCount = 0;
  let renamedCount = 0;
  let skippedCount = 0;
  let invalidCount = 0;
  let sanitizedCount = 0;
  let defaultConflictCount = 0;
  const nowIso = new Date().toISOString();

  for (const rawItem of record.recipes) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      invalidCount += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const rawName = sanitizeParticleRecipeText(item.name, PARTICLE_RECIPE_NAME_MAX);
    const nameKey = normalizeParticleRecipeNameKey(rawName);
    if (!rawName || !nameKey) {
      invalidCount += 1;
      continue;
    }
    const checked = sanitizeImportedParams(item.params);
    if (!checked.ok || !checked.params) {
      invalidCount += 1;
      continue;
    }
    if (checked.sanitized) {
      sanitizedCount += 1;
    }
    const note = sanitizeParticleRecipeText(item.note, PARTICLE_RECIPE_NOTE_MAX);
    const incomingFav = item.favorite === true;

    if (RESERVED_PRESET_NAME_KEYS.has(nameKey)) {
      defaultConflictCount += 1;
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      const renamed = buildUniqueRecipeName(rawName, usedNameKeys);
      const renamedKey = normalizeParticleRecipeNameKey(renamed);
      const created: ParticleRecipe = {
        id: mintRecipeId(),
        name: renamed,
        note,
        params: checked.params,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      indexByNameKey.set(renamedKey, nextRecipes.length);
      usedNameKeys.add(renamedKey);
      nextRecipes.push(created);
      if (incomingFav) nextFavSet.add(created.id);
      addedCount += 1;
      renamedCount += 1;
      continue;
    }

    const existingIdx = indexByNameKey.get(nameKey);
    if (existingIdx !== undefined) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        const existing = nextRecipes[existingIdx];
        nextRecipes[existingIdx] = {
          ...existing,
          name: existing.name,
          note,
          params: checked.params,
          updatedAt: nowIso,
        };
        if (incomingFav) nextFavSet.add(existing.id);
        overwrittenCount += 1;
        continue;
      }
      const renamed = buildUniqueRecipeName(rawName, usedNameKeys);
      const renamedKey = normalizeParticleRecipeNameKey(renamed);
      const created: ParticleRecipe = {
        id: mintRecipeId(),
        name: renamed,
        note,
        params: checked.params,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      indexByNameKey.set(renamedKey, nextRecipes.length);
      usedNameKeys.add(renamedKey);
      nextRecipes.push(created);
      if (incomingFav) nextFavSet.add(created.id);
      addedCount += 1;
      renamedCount += 1;
      continue;
    }

    const created: ParticleRecipe = {
      id: mintRecipeId(),
      name: rawName,
      note,
      params: checked.params,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    indexByNameKey.set(nameKey, nextRecipes.length);
    usedNameKeys.add(nameKey);
    nextRecipes.push(created);
    if (incomingFav) nextFavSet.add(created.id);
    addedCount += 1;
  }

  const parts: string[] = [];
  if (addedCount > 0) parts.push(`追加 ${addedCount}件`);
  if (overwrittenCount > 0) parts.push(`上書き ${overwrittenCount}件`);
  if (renamedCount > 0) parts.push(`別名変更 ${renamedCount}件`);
  if (skippedCount > 0) parts.push(`スキップ ${skippedCount}件`);
  if (invalidCount > 0) parts.push(`無効除外 ${invalidCount}件`);
  if (sanitizedCount > 0) parts.push(`範囲補正 ${sanitizedCount}件`);
  if (defaultConflictCount > 0) parts.push(`既定名保護 ${defaultConflictCount}件`);

  const summary =
    parts.length > 0 ? `取り込み完了: ${parts.join("・")}` : "取り込み対象がありませんでした。";

  return {
    ok: addedCount + overwrittenCount + skippedCount > 0,
    summary,
    recipes: nextRecipes,
    favoriteIds: [...nextFavSet],
    addedCount,
    overwrittenCount,
    renamedCount,
    skippedCount,
    invalidCount,
    sanitizedCount,
    defaultConflictCount,
  };
}

const initialPersisted = readPersistedState();

let currentSnapshot: ParticlePresetStoreSnapshot = {
  recipes: initialPersisted.recipes,
  favoriteIds: initialPersisted.favoriteIds,
  clipboard: null,
};

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitSnapshot(
  next: ParticlePresetStoreSnapshot,
  persist = true,
): ParticlePresetStoreSnapshot {
  if (next === currentSnapshot) return currentSnapshot;
  currentSnapshot = next;
  if (persist) {
    writePersistedState(currentSnapshot);
  }
  emitChange();
  return currentSnapshot;
}

export function getParticlePresetStoreSnapshot(): ParticlePresetStoreSnapshot {
  return currentSnapshot;
}

export function subscribeParticlePresetStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useParticlePresetStore(): ParticlePresetStoreSnapshot {
  return useSyncExternalStore(
    subscribeParticlePresetStore,
    getParticlePresetStoreSnapshot,
    getParticlePresetStoreSnapshot,
  );
}

export const particlePresetActions = {
  saveRecipe(input: {
    readonly name: string;
    readonly note?: string;
    readonly layer: ParticleLayerSpec;
    readonly favorite?: boolean;
  }): SaveParticleRecipeResult {
    const cleanName = sanitizeParticleRecipeText(input.name, PARTICLE_RECIPE_NAME_MAX);
    if (!cleanName) {
      return { ok: false, error: "レシピ名を入力してください。" };
    }
    const nameKey = normalizeParticleRecipeNameKey(cleanName);
    if (RESERVED_PRESET_NAME_KEYS.has(nameKey)) {
      return { ok: false, error: "既定の演出名（雨・紙吹雪）と同じ名前は使用できません。" };
    }
    if (currentSnapshot.recipes.some((r) => normalizeParticleRecipeNameKey(r.name) === nameKey)) {
      return { ok: false, error: "同じ名前の自作レシピがすでに存在します。" };
    }

    const nowIso = new Date().toISOString();
    const recipe: ParticleRecipe = {
      id: mintRecipeId(),
      name: cleanName,
      note: sanitizeParticleRecipeText(input.note ?? "", PARTICLE_RECIPE_NOTE_MAX),
      params: extractParticleRecipeParams(input.layer),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const nextRecipes = [...currentSnapshot.recipes, recipe];
    const nextFavoriteIds = input.favorite
      ? [...currentSnapshot.favoriteIds, recipe.id]
      : currentSnapshot.favoriteIds;

    commitSnapshot({
      ...currentSnapshot,
      recipes: nextRecipes,
      favoriteIds: nextFavoriteIds,
    });
    return { ok: true, recipe };
  },

  deleteRecipe(id: string): boolean {
    if (!currentSnapshot.recipes.some((r) => r.id === id)) return false;
    commitSnapshot({
      ...currentSnapshot,
      recipes: currentSnapshot.recipes.filter((r) => r.id !== id),
      favoriteIds: currentSnapshot.favoriteIds.filter((favId) => favId !== id),
    });
    return true;
  },

  toggleFavorite(id: string): boolean {
    if (!currentSnapshot.recipes.some((r) => r.id === id)) return false;
    const favSet = new Set(currentSnapshot.favoriteIds);
    if (favSet.has(id)) {
      favSet.delete(id);
    } else {
      favSet.add(id);
    }
    const validIds = new Set(currentSnapshot.recipes.map((r) => r.id));
    commitSnapshot({
      ...currentSnapshot,
      favoriteIds: [...favSet].filter((favId) => validIds.has(favId)),
    });
    return true;
  },

  copyFromLayer(layer: ParticleLayerSpec): ParticleRecipeParams {
    const params = extractParticleRecipeParams(layer);
    commitSnapshot(
      {
        ...currentSnapshot,
        clipboard: params,
      },
      false,
    );
    return params;
  },

  clearClipboard(): void {
    if (currentSnapshot.clipboard === null) return;
    commitSnapshot({ ...currentSnapshot, clipboard: null }, false);
  },

  exportToJson(): ExportParticleRecipesResult {
    return exportParticleRecipesToJson(currentSnapshot.recipes, currentSnapshot.favoriteIds);
  },

  importFromJson(
    rawJson: string,
    policy: ParticleRecipeConflictPolicy,
  ): ImportParticleRecipesResult {
    const res = importParticleRecipesFromJson(
      rawJson,
      currentSnapshot.recipes,
      currentSnapshot.favoriteIds,
      policy,
    );
    if (res.ok && (res.addedCount > 0 || res.overwrittenCount > 0)) {
      commitSnapshot({
        ...currentSnapshot,
        recipes: res.recipes,
        favoriteIds: res.favoriteIds,
      });
    }
    return res;
  },

  reloadFromStorage(): void {
    const reloaded = readPersistedState();
    commitSnapshot(
      {
        recipes: reloaded.recipes,
        favoriteIds: reloaded.favoriteIds,
        clipboard: currentSnapshot.clipboard,
      },
      false,
    );
  },

  resetAllForTests(): void {
    clearPersistedState();
    commitSnapshot({ recipes: [], favoriteIds: [], clipboard: null }, false);
  },
};
