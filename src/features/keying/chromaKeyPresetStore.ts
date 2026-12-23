import { useSyncExternalStore } from "react";
import {
  applyKeyerParamsPreservingView,
  KEYER_PRESETS,
  type KeyerConfig,
  type KeyerParams,
  normalizeHexColor,
  normalizeKeyerConfig,
  pickKeyerParams,
} from "./keyerMath";

export const CHROMA_KEY_PRESET_STORAGE_KEY = "shitateya.timeline.chromaKeyPresets.v1";
export const CHROMA_KEY_PRESET_PACK_SCHEMA = "shitateya.chroma-key-presets";
export const CHROMA_KEY_PRESET_NAME_MAX = 60;
export const CHROMA_KEY_PRESET_NOTE_MAX = 200;

export type ChromaKeyPresetConflictPolicy = "skip" | "overwrite" | "rename";

export interface CustomKeyerPreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly params: KeyerParams;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ChromaKeyPresetStoreSnapshot {
  readonly presets: readonly CustomKeyerPreset[];
  readonly favoriteIds: readonly string[];
  readonly clipboard: KeyerParams | null;
}

export interface SaveCustomKeyerPresetResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly preset?: CustomKeyerPreset;
}

export interface ExportChromaKeyPresetsResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly json: string;
  readonly count: number;
}

export interface ImportChromaKeyPresetsResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly summary: string;
  readonly presets: readonly CustomKeyerPreset[];
  readonly favoriteIds: readonly string[];
  readonly addedCount: number;
  readonly overwrittenCount: number;
  readonly renamedCount: number;
  readonly skippedCount: number;
  readonly invalidCount: number;
  readonly sanitizedCount: number;
  readonly defaultConflictCount: number;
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

export function sanitizePresetText(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw).trim().slice(0, maxLength);
}

export function normalizePresetNameKey(name: string): string {
  return sanitizePresetText(name, CHROMA_KEY_PRESET_NAME_MAX).toLocaleLowerCase("ja-JP");
}

const DEFAULT_PRESET_NAME_KEYS = new Set<string>(
  KEYER_PRESETS.map((preset) => normalizePresetNameKey(preset.label)),
);

export function isDefaultKeyerPresetName(name: string): boolean {
  const key = normalizePresetNameKey(name);
  return key.length > 0 && DEFAULT_PRESET_NAME_KEYS.has(key);
}

let idCounter = 1;

function mintInternalPresetId(): string {
  idCounter += 1;
  return `custom-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

function buildUniquePresetName(baseName: string, usedKeys: ReadonlySet<string>): string {
  const trimmedBase = sanitizePresetText(baseName, CHROMA_KEY_PRESET_NAME_MAX - 8) || "自作設定";
  for (let index = 2; index < 1000; index += 1) {
    const candidate = `${trimmedBase} (${index})`.slice(0, CHROMA_KEY_PRESET_NAME_MAX);
    const key = normalizePresetNameKey(candidate);
    if (!usedKeys.has(key) && !DEFAULT_PRESET_NAME_KEYS.has(key)) {
      return candidate;
    }
  }
  return `${trimmedBase} (${Date.now().toString(36)})`.slice(0, CHROMA_KEY_PRESET_NAME_MAX);
}

function isStrictHexColor(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  return /^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/.test(trimmed);
}

function sanitizeImportedParams(rawParams: unknown): {
  readonly ok: boolean;
  readonly params?: KeyerParams;
  readonly sanitized: boolean;
} {
  if (!rawParams || typeof rawParams !== "object" || Array.isArray(rawParams)) {
    return { ok: false, sanitized: false };
  }
  const src = rawParams as Record<string, unknown>;
  let sanitized = false;

  if (src.mode !== undefined && src.mode !== "chroma" && src.mode !== "luma") {
    return { ok: false, sanitized: false };
  }
  if (
    src.lumaMode !== undefined &&
    src.lumaMode !== "black" &&
    src.lumaMode !== "white" &&
    src.lumaMode !== "band"
  ) {
    return { ok: false, sanitized: false };
  }

  let keyColorHex = "#00b140";
  if (src.keyColorHex !== undefined) {
    if (!isStrictHexColor(src.keyColorHex)) {
      sanitized = true;
      keyColorHex = "#00b140";
    } else {
      const normalized = normalizeHexColor(src.keyColorHex as string, "#00b140");
      if (normalized !== (src.keyColorHex as string).trim().toLowerCase()) {
        sanitized = true;
      }
      keyColorHex = normalized;
    }
  }

  const readClampedNumber = (raw: unknown, fallback: number, min: number, max: number): number => {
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

  const normalized = normalizeKeyerConfig({
    enabled: typeof src.enabled === "boolean" ? src.enabled : true,
    mode: src.mode === "luma" ? "luma" : "chroma",
    keyColorHex,
    similarity: readClampedNumber(src.similarity, 0.28, 0, 1),
    smoothness: readClampedNumber(src.smoothness, 0.07, 0, 1),
    spillSuppression: readClampedNumber(src.spillSuppression, 0.65, 0, 1),
    matteChoke: readClampedNumber(src.matteChoke, 0, -1, 1),
    edgeFeather: readClampedNumber(src.edgeFeather, 0, 0, 1),
    invertMatte: typeof src.invertMatte === "boolean" ? src.invertMatte : false,
    lumaMode: src.lumaMode === "white" || src.lumaMode === "band" ? src.lumaMode : "black",
    lumaLowThreshold: readClampedNumber(src.lumaLowThreshold, 0.12, 0, 1),
    lumaHighThreshold: readClampedNumber(src.lumaHighThreshold, 0.88, 0, 1),
    lumaSoftness: readClampedNumber(src.lumaSoftness, 0.08, 0, 1),
  });

  if (
    (src.enabled !== undefined && typeof src.enabled !== "boolean") ||
    (src.invertMatte !== undefined && typeof src.invertMatte !== "boolean")
  ) {
    sanitized = true;
  }

  return {
    ok: true,
    params: pickKeyerParams(normalized),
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
  presets: readonly CustomKeyerPreset[];
  favoriteIds: readonly string[];
} {
  const storage = resolveStorage();
  if (!storage) return { presets: [], favoriteIds: [] };
  try {
    const raw = storage.getItem(CHROMA_KEY_PRESET_STORAGE_KEY);
    if (!raw) return { presets: [], favoriteIds: [] };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { presets: [], favoriteIds: [] };
    }
    const record = parsed as Record<string, unknown>;
    const rawPresets = Array.isArray(record.presets) ? record.presets : [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const presets: CustomKeyerPreset[] = [];
    const nowIso = new Date().toISOString();

    for (const item of rawPresets) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const name = sanitizePresetText(entry.name, CHROMA_KEY_PRESET_NAME_MAX);
      const nameKey = normalizePresetNameKey(name);
      if (!name || !nameKey || DEFAULT_PRESET_NAME_KEYS.has(nameKey) || seenNames.has(nameKey)) {
        continue;
      }
      const checked = sanitizeImportedParams(entry.params);
      if (!checked.ok || !checked.params) continue;
      const rawId =
        typeof entry.id === "string" && entry.id.trim().length > 0
          ? entry.id.trim()
          : mintInternalPresetId();
      const id = seenIds.has(rawId) ? mintInternalPresetId() : rawId;
      seenIds.add(id);
      seenNames.add(nameKey);
      presets.push({
        id,
        name,
        note: sanitizePresetText(entry.note, CHROMA_KEY_PRESET_NOTE_MAX),
        params: checked.params,
        createdAt: typeof entry.createdAt === "string" ? entry.createdAt : nowIso,
        updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : nowIso,
      });
    }

    const rawFavorites = Array.isArray(record.favoriteIds) ? record.favoriteIds : [];
    const validIds = new Set(presets.map((preset) => preset.id));
    const favoriteSet = new Set<string>();
    for (const fav of rawFavorites) {
      if (typeof fav === "string" && validIds.has(fav)) {
        favoriteSet.add(fav);
      }
    }

    return {
      presets,
      favoriteIds: [...favoriteSet],
    };
  } catch {
    return { presets: [], favoriteIds: [] };
  }
}

function writePersistedState(snapshot: ChromaKeyPresetStoreSnapshot): void {
  const storage = resolveStorage();
  if (!storage) return;
  try {
    storage.setItem(
      CHROMA_KEY_PRESET_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        presets: snapshot.presets,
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
    storage.removeItem(CHROMA_KEY_PRESET_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function filterAndSortCustomPresets(
  presets: readonly CustomKeyerPreset[],
  favoriteIds: readonly string[],
  query: string,
  favoritesOnly = false,
): CustomKeyerPreset[] {
  const favSet = new Set(favoriteIds);
  const needle = query.trim().toLocaleLowerCase("ja-JP");

  const filtered = presets.filter((preset) => {
    if (favoritesOnly && !favSet.has(preset.id)) {
      return false;
    }
    if (!needle) return true;
    const modeLabel = preset.params.mode === "chroma" ? "クロマキー" : "ルマキー";
    const lumaLabel =
      preset.params.mode === "luma"
        ? preset.params.lumaMode === "white"
          ? "白背景抜き"
          : preset.params.lumaMode === "band"
            ? "帯域指定"
            : "黒背景抜き"
        : "";
    const haystack = [preset.name, preset.note, preset.params.keyColorHex, modeLabel, lumaLabel]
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

export function exportChromaKeyPresetsToJson(
  presets: readonly CustomKeyerPreset[],
  favoriteIds: readonly string[],
): ExportChromaKeyPresetsResult {
  if (presets.length === 0) {
    return {
      ok: false,
      error: "書き出す自作設定がありません。",
      json: "",
      count: 0,
    };
  }
  const favSet = new Set(favoriteIds);
  const payload = {
    schema: CHROMA_KEY_PRESET_PACK_SCHEMA,
    version: 1,
    exportedAt: new Date().toISOString(),
    presets: presets.map((preset) => ({
      name: preset.name,
      note: preset.note,
      favorite: favSet.has(preset.id),
      params: pickKeyerParams(preset.params),
    })),
  };
  return {
    ok: true,
    json: JSON.stringify(payload, null, 2),
    count: presets.length,
  };
}

export function importChromaKeyPresetsFromJson(
  rawJson: string,
  existingPresets: readonly CustomKeyerPreset[],
  existingFavoriteIds: readonly string[],
  policy: ChromaKeyPresetConflictPolicy,
): ImportChromaKeyPresetsResult {
  const baseFail = (error: string): ImportChromaKeyPresetsResult => ({
    ok: false,
    error,
    summary: error,
    presets: existingPresets,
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
    return baseFail("取り込む設定データを入力してください。");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return baseFail("設定データの形式を読み取れませんでした（JSON が破損しています）。");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return baseFail("設定データの形式が正しくありません。");
  }

  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.presets)) {
    return baseFail("設定データに設定一覧が含まれていません。");
  }
  if (record.presets.length === 0) {
    return baseFail("設定一覧が空のため、取り込みできる項目がありません。");
  }

  const nextPresets: CustomKeyerPreset[] = [...existingPresets];
  const nextFavSet = new Set(
    existingFavoriteIds.filter((id) => nextPresets.some((p) => p.id === id)),
  );
  const indexByNameKey = new Map<string, number>();
  nextPresets.forEach((preset, idx) => {
    indexByNameKey.set(normalizePresetNameKey(preset.name), idx);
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

  for (const rawItem of record.presets) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      invalidCount += 1;
      continue;
    }
    const item = rawItem as Record<string, unknown>;
    const rawName = sanitizePresetText(item.name, CHROMA_KEY_PRESET_NAME_MAX);
    const nameKey = normalizePresetNameKey(rawName);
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
    const note = sanitizePresetText(item.note, CHROMA_KEY_PRESET_NOTE_MAX);
    const incomingFav = item.favorite === true;

    // Protect built-in presets even when policy is "overwrite"
    if (DEFAULT_PRESET_NAME_KEYS.has(nameKey)) {
      defaultConflictCount += 1;
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      const renamed = buildUniquePresetName(rawName, usedNameKeys);
      const renamedKey = normalizePresetNameKey(renamed);
      const created: CustomKeyerPreset = {
        id: mintInternalPresetId(),
        name: renamed,
        note,
        params: checked.params,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      indexByNameKey.set(renamedKey, nextPresets.length);
      usedNameKeys.add(renamedKey);
      nextPresets.push(created);
      if (incomingFav) {
        nextFavSet.add(created.id);
      }
      addedCount += 1;
      renamedCount += 1;
      continue;
    }

    const existingIndex = indexByNameKey.get(nameKey);
    if (existingIndex !== undefined) {
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      if (policy === "overwrite") {
        const existing = nextPresets[existingIndex];
        nextPresets[existingIndex] = {
          ...existing,
          name: existing.name,
          note,
          params: checked.params,
          updatedAt: nowIso,
        };
        // Preserve existing favorite status on overwrite; promote if incoming explicitly marks favorite
        if (incomingFav) {
          nextFavSet.add(existing.id);
        }
        overwrittenCount += 1;
        continue;
      }
      const renamed = buildUniquePresetName(rawName, usedNameKeys);
      const renamedKey = normalizePresetNameKey(renamed);
      const created: CustomKeyerPreset = {
        id: mintInternalPresetId(),
        name: renamed,
        note,
        params: checked.params,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      indexByNameKey.set(renamedKey, nextPresets.length);
      usedNameKeys.add(renamedKey);
      nextPresets.push(created);
      if (incomingFav) {
        nextFavSet.add(created.id);
      }
      addedCount += 1;
      renamedCount += 1;
      continue;
    }

    const created: CustomKeyerPreset = {
      id: mintInternalPresetId(),
      name: rawName,
      note,
      params: checked.params,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    indexByNameKey.set(nameKey, nextPresets.length);
    usedNameKeys.add(nameKey);
    nextPresets.push(created);
    if (incomingFav) {
      nextFavSet.add(created.id);
    }
    addedCount += 1;
  }

  const parts: string[] = [];
  if (addedCount > 0) parts.push(`追加 ${addedCount}件`);
  if (overwrittenCount > 0) parts.push(`上書き ${overwrittenCount}件`);
  if (renamedCount > 0) parts.push(`別名変更 ${renamedCount}件`);
  if (skippedCount > 0) parts.push(`スキップ ${skippedCount}件`);
  if (invalidCount > 0) parts.push(`無効除外 ${invalidCount}件`);
  if (sanitizedCount > 0) parts.push(`範囲補正 ${sanitizedCount}件`);
  if (defaultConflictCount > 0) {
    parts.push(`既定設定保護 ${defaultConflictCount}件`);
  }

  const validChanges = addedCount + overwrittenCount;
  const summary =
    parts.length > 0 ? `取り込み完了: ${parts.join("・")}` : "取り込み対象がありませんでした。";

  return {
    ok: validChanges > 0 || skippedCount > 0,
    summary,
    presets: nextPresets,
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

let currentSnapshot: ChromaKeyPresetStoreSnapshot = {
  presets: initialPersisted.presets,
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
  next: ChromaKeyPresetStoreSnapshot,
  persist = true,
): ChromaKeyPresetStoreSnapshot {
  if (next === currentSnapshot) return currentSnapshot;
  currentSnapshot = next;
  if (persist) {
    writePersistedState(currentSnapshot);
  }
  emitChange();
  return currentSnapshot;
}

export function getChromaKeyPresetStoreSnapshot(): ChromaKeyPresetStoreSnapshot {
  return currentSnapshot;
}

export function subscribeChromaKeyPresetStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useChromaKeyPresetStore(): ChromaKeyPresetStoreSnapshot {
  return useSyncExternalStore(
    subscribeChromaKeyPresetStore,
    getChromaKeyPresetStoreSnapshot,
    getChromaKeyPresetStoreSnapshot,
  );
}

export const chromaKeyPresetActions = {
  savePreset(input: {
    readonly name: string;
    readonly note?: string;
    readonly config: KeyerConfig;
    readonly favorite?: boolean;
  }): SaveCustomKeyerPresetResult {
    const cleanName = sanitizePresetText(input.name, CHROMA_KEY_PRESET_NAME_MAX);
    if (!cleanName) {
      return { ok: false, error: "設定名を入力してください。" };
    }
    const nameKey = normalizePresetNameKey(cleanName);
    if (DEFAULT_PRESET_NAME_KEYS.has(nameKey)) {
      return { ok: false, error: "既定の収録設定と同じ名前は使用できません。" };
    }
    if (currentSnapshot.presets.some((preset) => normalizePresetNameKey(preset.name) === nameKey)) {
      return { ok: false, error: "同じ名前の自作設定がすでに存在します。" };
    }

    const nowIso = new Date().toISOString();
    const preset: CustomKeyerPreset = {
      id: mintInternalPresetId(),
      name: cleanName,
      note: sanitizePresetText(input.note ?? "", CHROMA_KEY_PRESET_NOTE_MAX),
      params: pickKeyerParams(input.config),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const nextPresets = [...currentSnapshot.presets, preset];
    const nextFavoriteIds = input.favorite
      ? [...currentSnapshot.favoriteIds, preset.id]
      : currentSnapshot.favoriteIds;

    commitSnapshot({
      ...currentSnapshot,
      presets: nextPresets,
      favoriteIds: nextFavoriteIds,
    });
    return { ok: true, preset };
  },

  deletePreset(id: string): boolean {
    const exists = currentSnapshot.presets.some((preset) => preset.id === id);
    if (!exists) return false;
    commitSnapshot({
      ...currentSnapshot,
      presets: currentSnapshot.presets.filter((preset) => preset.id !== id),
      favoriteIds: currentSnapshot.favoriteIds.filter((favId) => favId !== id),
    });
    return true;
  },

  toggleFavorite(id: string): boolean {
    const exists = currentSnapshot.presets.some((preset) => preset.id === id);
    if (!exists) return false;
    const favSet = new Set(currentSnapshot.favoriteIds);
    if (favSet.has(id)) {
      favSet.delete(id);
    } else {
      favSet.add(id);
    }
    const validIds = new Set(currentSnapshot.presets.map((preset) => preset.id));
    commitSnapshot({
      ...currentSnapshot,
      favoriteIds: [...favSet].filter((favId) => validIds.has(favId)),
    });
    return true;
  },

  copyConfig(config: KeyerConfig): KeyerParams {
    const params = pickKeyerParams(config);
    commitSnapshot(
      {
        ...currentSnapshot,
        clipboard: params,
      },
      false,
    );
    return params;
  },

  pasteOntoConfig(current: KeyerConfig): KeyerConfig | null {
    if (!currentSnapshot.clipboard) return null;
    return applyKeyerParamsPreservingView(current, currentSnapshot.clipboard);
  },

  exportToJson(): ExportChromaKeyPresetsResult {
    return exportChromaKeyPresetsToJson(currentSnapshot.presets, currentSnapshot.favoriteIds);
  },

  importFromJson(
    rawJson: string,
    policy: ChromaKeyPresetConflictPolicy,
  ): ImportChromaKeyPresetsResult {
    const result = importChromaKeyPresetsFromJson(
      rawJson,
      currentSnapshot.presets,
      currentSnapshot.favoriteIds,
      policy,
    );
    if (result.ok && (result.addedCount > 0 || result.overwrittenCount > 0)) {
      commitSnapshot({
        ...currentSnapshot,
        presets: result.presets,
        favoriteIds: result.favoriteIds,
      });
    }
    return result;
  },

  reloadFromStorage(): void {
    const reloaded = readPersistedState();
    commitSnapshot(
      {
        presets: reloaded.presets,
        favoriteIds: reloaded.favoriteIds,
        clipboard: currentSnapshot.clipboard,
      },
      false,
    );
  },

  resetAllForTests(): void {
    clearPersistedState();
    commitSnapshot({ presets: [], favoriteIds: [], clipboard: null }, false);
  },
};
