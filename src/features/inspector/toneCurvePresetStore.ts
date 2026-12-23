import { useSyncExternalStore } from "react";
import {
  type CurveControlPoint,
  TONE_CURVE_CHANNELS,
  TONE_CURVE_PRESETS,
  type ToneCurveChannel,
  type ToneCurveState,
} from "./toneCurveMath";

export const TONE_CURVE_PRESET_STORAGE_KEY = "shitateya.photo.toneCurvePresets.v1";
export const TONE_CURVE_PRESET_PACK_SCHEMA = "shitateya.tone-curve-presets";
export const TONE_CURVE_PRESET_NAME_MAX = 60;
export const TONE_CURVE_PRESET_NOTE_MAX = 200;

export type ToneCurveConflictPolicy = "skip" | "overwrite" | "rename";

export interface ToneCurvePreset {
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly curve: ToneCurveState;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ToneCurvePresetStoreSnapshot {
  readonly presets: readonly ToneCurvePreset[];
  readonly favoriteIds: readonly string[];
  readonly clipboard: ToneCurveState | null;
}

export interface SaveToneCurvePresetResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly preset?: ToneCurvePreset;
}

export interface ExportToneCurvePresetsResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly json: string;
  readonly count: number;
}

export interface ImportToneCurvePresetsResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly summary: string;
  readonly presets: readonly ToneCurvePreset[];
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
      if (code === 0x09 || code === 0x0a || code === 0x0d) out += " ";
      continue;
    }
    out += raw[i];
  }
  return out;
}

export function sanitizeToneCurveText(raw: unknown, maxLength: number): string {
  if (typeof raw !== "string") return "";
  return stripControlChars(raw).trim().slice(0, maxLength);
}

export function normalizeToneCurveNameKey(name: string): string {
  return sanitizeToneCurveText(name, TONE_CURVE_PRESET_NAME_MAX).toLocaleLowerCase("ja-JP");
}

const RESERVED_PRESET_NAME_KEYS = new Set<string>(
  TONE_CURVE_PRESETS.map((p) => normalizeToneCurveNameKey(p.label)),
);

export function isReservedToneCurvePresetName(name: string): boolean {
  const key = normalizeToneCurveNameKey(name);
  return key.length > 0 && RESERVED_PRESET_NAME_KEYS.has(key);
}

let idCounter = 1;

function mintPresetId(): string {
  idCounter += 1;
  return `tc-${Date.now().toString(36)}-${idCounter.toString(36)}`;
}

function buildUniquePresetName(baseName: string, usedKeys: ReadonlySet<string>): string {
  const trimmedBase = sanitizeToneCurveText(baseName, TONE_CURVE_PRESET_NAME_MAX - 8) || "自作曲線";
  for (let i = 2; i < 1000; i += 1) {
    const candidate = `${trimmedBase} (${i})`.slice(0, TONE_CURVE_PRESET_NAME_MAX);
    const key = normalizeToneCurveNameKey(candidate);
    if (!usedKeys.has(key) && !RESERVED_PRESET_NAME_KEYS.has(key)) {
      return candidate;
    }
  }
  return `${trimmedBase} (${Date.now().toString(36)})`.slice(0, TONE_CURVE_PRESET_NAME_MAX);
}

export function cloneToneCurveState(curve: ToneCurveState): ToneCurveState {
  return {
    rgb: curve.rgb.map((pt) => ({ x: pt.x, y: pt.y })),
    r: curve.r.map((pt) => ({ x: pt.x, y: pt.y })),
    g: curve.g.map((pt) => ({ x: pt.x, y: pt.y })),
    b: curve.b.map((pt) => ({ x: pt.x, y: pt.y })),
  };
}

function arePointsListEqual(
  a: readonly CurveControlPoint[],
  b: readonly CurveControlPoint[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].x !== b[i].x || a[i].y !== b[i].y) return false;
  }
  return true;
}

export function diffToneCurveChannels(a: ToneCurveState, b: ToneCurveState): ToneCurveChannel[] {
  const changed: ToneCurveChannel[] = [];
  for (const ch of TONE_CURVE_CHANNELS) {
    if (!arePointsListEqual(a[ch.id], b[ch.id])) {
      changed.push(ch.id);
    }
  }
  return changed;
}

/**
 * Sanitizes a raw control point array into strictly increasing `x` in `[0..255]`,
 * clamped `y` in `[0..255]`, and guaranteed endpoints at `x = 0` and `x = 255`.
 */
export function sanitizeCurvePoints(rawPoints: unknown): {
  readonly ok: boolean;
  readonly points: CurveControlPoint[];
  readonly sanitized: boolean;
} {
  if (!Array.isArray(rawPoints)) {
    return {
      ok: false,
      points: [
        { x: 0, y: 0 },
        { x: 255, y: 255 },
      ],
      sanitized: true,
    };
  }

  let sanitized = false;
  const cleaned: CurveControlPoint[] = [];
  for (const item of rawPoints) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      sanitized = true;
      continue;
    }
    const pt = item as Record<string, unknown>;
    if (
      typeof pt.x !== "number" ||
      !Number.isFinite(pt.x) ||
      typeof pt.y !== "number" ||
      !Number.isFinite(pt.y)
    ) {
      sanitized = true;
      continue;
    }
    const cx = Math.max(0, Math.min(255, Math.round(pt.x)));
    const cy = Math.max(0, Math.min(255, Math.round(pt.y)));
    if (cx !== pt.x || cy !== pt.y) sanitized = true;
    cleaned.push({ x: cx, y: cy });
  }

  // Check if input order was non-monotonic
  for (let i = 1; i < cleaned.length; i += 1) {
    if (cleaned[i].x <= cleaned[i - 1].x) {
      sanitized = true;
      break;
    }
  }

  cleaned.sort((a, b) => a.x - b.x);

  // Deduplicate identical x coordinates (last wins)
  const deduped: CurveControlPoint[] = [];
  for (const pt of cleaned) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.x === pt.x) {
      deduped[deduped.length - 1] = pt;
      sanitized = true;
    } else {
      deduped.push(pt);
    }
  }

  if (deduped.length === 0 || deduped[0].x !== 0) {
    deduped.unshift({ x: 0, y: 0 });
    sanitized = true;
  }
  if (deduped[deduped.length - 1].x !== 255) {
    deduped.push({ x: 255, y: 255 });
    sanitized = true;
  }

  // Cap total control points safely at 16 (preserving endpoints)
  if (deduped.length > 16) {
    sanitized = true;
    const head = deduped[0];
    const tail = deduped[deduped.length - 1];
    return {
      ok: true,
      points: [head, ...deduped.slice(1, 15), tail],
      sanitized,
    };
  }

  return { ok: true, points: deduped, sanitized };
}

function sanitizeImportedCurve(rawCurve: unknown): {
  readonly ok: boolean;
  readonly curve?: ToneCurveState;
  readonly sanitized: boolean;
} {
  if (!rawCurve || typeof rawCurve !== "object" || Array.isArray(rawCurve)) {
    return { ok: false, sanitized: false };
  }
  const src = rawCurve as Record<string, unknown>;
  const channels: ToneCurveChannel[] = ["rgb", "r", "g", "b"];
  let hasAnyArray = false;
  let sanitized = false;
  const out: Partial<ToneCurveState> = {};

  for (const ch of channels) {
    if (src[ch] === undefined) {
      out[ch] = [
        { x: 0, y: 0 },
        { x: 255, y: 255 },
      ];
      continue;
    }
    const res = sanitizeCurvePoints(src[ch]);
    if (res.ok) hasAnyArray = true;
    if (res.sanitized) sanitized = true;
    out[ch] = res.points;
  }

  if (!hasAnyArray) return { ok: false, sanitized: false };
  return {
    ok: true,
    curve: out as ToneCurveState,
    sanitized,
  };
}

function resolveStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback
  }
  try {
    if (typeof globalThis.sessionStorage !== "undefined" && globalThis.sessionStorage) {
      return globalThis.sessionStorage;
    }
  } catch {
    // Ignore
  }
  return null;
}

function readPersistedState(): {
  presets: readonly ToneCurvePreset[];
  favoriteIds: readonly string[];
} {
  const storage = resolveStorage();
  if (!storage) return { presets: [], favoriteIds: [] };
  try {
    const raw = storage.getItem(TONE_CURVE_PRESET_STORAGE_KEY);
    if (!raw) return { presets: [], favoriteIds: [] };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { presets: [], favoriteIds: [] };
    }
    const record = parsed as Record<string, unknown>;
    const rawList = Array.isArray(record.presets) ? record.presets : [];
    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const presets: ToneCurvePreset[] = [];
    const nowIso = new Date().toISOString();

    for (const item of rawList) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const name = sanitizeToneCurveText(entry.name, TONE_CURVE_PRESET_NAME_MAX);
      const nameKey = normalizeToneCurveNameKey(name);
      if (!name || !nameKey || RESERVED_PRESET_NAME_KEYS.has(nameKey) || seenNames.has(nameKey)) {
        continue;
      }
      const checked = sanitizeImportedCurve(entry.curve);
      if (!checked.ok || !checked.curve) continue;
      const rawId =
        typeof entry.id === "string" && entry.id.trim().length > 0
          ? entry.id.trim()
          : mintPresetId();
      const id = seenIds.has(rawId) ? mintPresetId() : rawId;
      seenIds.add(id);
      seenNames.add(nameKey);
      presets.push({
        id,
        name,
        note: sanitizeToneCurveText(entry.note, TONE_CURVE_PRESET_NOTE_MAX),
        curve: checked.curve,
        createdAt: typeof entry.createdAt === "string" ? entry.createdAt : nowIso,
        updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : nowIso,
      });
    }

    const validIds = new Set(presets.map((p) => p.id));
    const favSet = new Set<string>();
    for (const fav of Array.isArray(record.favoriteIds) ? record.favoriteIds : []) {
      if (typeof fav === "string" && validIds.has(fav)) favSet.add(fav);
    }

    return { presets, favoriteIds: [...favSet] };
  } catch {
    return { presets: [], favoriteIds: [] };
  }
}

function writePersistedState(snapshot: ToneCurvePresetStoreSnapshot): void {
  const storage = resolveStorage();
  if (!storage) return;
  try {
    storage.setItem(
      TONE_CURVE_PRESET_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        presets: snapshot.presets,
        favoriteIds: snapshot.favoriteIds,
      }),
    );
  } catch {
    // Ignore quota errors
  }
}

function clearPersistedState(): void {
  const storage = resolveStorage();
  if (!storage) return;
  try {
    storage.removeItem(TONE_CURVE_PRESET_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function filterAndSortToneCurvePresets(
  presets: readonly ToneCurvePreset[],
  favoriteIds: readonly string[],
  query: string,
  favoritesOnly = false,
): ToneCurvePreset[] {
  const favSet = new Set(favoriteIds);
  const needle = query.trim().toLocaleLowerCase("ja-JP");

  const filtered = presets.filter((preset) => {
    if (favoritesOnly && !favSet.has(preset.id)) return false;
    if (!needle) return true;
    const haystack = [preset.name, preset.note].join(" ").toLocaleLowerCase("ja-JP");
    return haystack.includes(needle);
  });

  return [...filtered].sort((a, b) => {
    const aFav = favSet.has(a.id) ? 0 : 1;
    const bFav = favSet.has(b.id) ? 0 : 1;
    return aFav - bFav;
  });
}

export function exportToneCurvePresetsToJson(
  presets: readonly ToneCurvePreset[],
  favoriteIds: readonly string[],
): ExportToneCurvePresetsResult {
  if (presets.length === 0) {
    return {
      ok: false,
      error: "書き出す自作曲線レシピがありません。",
      json: "",
      count: 0,
    };
  }
  const favSet = new Set(favoriteIds);
  const payload = {
    schema: TONE_CURVE_PRESET_PACK_SCHEMA,
    version: 1,
    exportedAt: new Date().toISOString(),
    presets: presets.map((preset) => ({
      name: preset.name,
      note: preset.note,
      favorite: favSet.has(preset.id),
      curve: cloneToneCurveState(preset.curve),
    })),
  };
  return {
    ok: true,
    json: JSON.stringify(payload, null, 2),
    count: presets.length,
  };
}

export function importToneCurvePresetsFromJson(
  rawJson: string,
  existingPresets: readonly ToneCurvePreset[],
  existingFavoriteIds: readonly string[],
  policy: ToneCurveConflictPolicy,
): ImportToneCurvePresetsResult {
  const baseFail = (error: string): ImportToneCurvePresetsResult => ({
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
  if (!trimmed) return baseFail("取り込む曲線データを入力してください。");

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return baseFail("曲線データの形式を読み取れませんでした（JSON が破損しています）。");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return baseFail("曲線データの形式が正しくありません。");
  }
  const record = parsed as Record<string, unknown>;
  if (!Array.isArray(record.presets)) {
    return baseFail("曲線データに一覧が含まれていません。");
  }
  if (record.presets.length === 0) {
    return baseFail("曲線一覧が空のため、取り込みできる項目がありません。");
  }

  const nextPresets: ToneCurvePreset[] = [...existingPresets];
  const nextFavSet = new Set(
    existingFavoriteIds.filter((id) => nextPresets.some((p) => p.id === id)),
  );
  const indexByNameKey = new Map<string, number>();
  nextPresets.forEach((p, idx) => {
    indexByNameKey.set(normalizeToneCurveNameKey(p.name), idx);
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
    const rawName = sanitizeToneCurveText(item.name, TONE_CURVE_PRESET_NAME_MAX);
    const nameKey = normalizeToneCurveNameKey(rawName);
    if (!rawName || !nameKey) {
      invalidCount += 1;
      continue;
    }
    const checked = sanitizeImportedCurve(item.curve);
    if (!checked.ok || !checked.curve) {
      invalidCount += 1;
      continue;
    }
    if (checked.sanitized) sanitizedCount += 1;
    const note = sanitizeToneCurveText(item.note, TONE_CURVE_PRESET_NOTE_MAX);
    const incomingFav = item.favorite === true;

    if (RESERVED_PRESET_NAME_KEYS.has(nameKey)) {
      defaultConflictCount += 1;
      if (policy === "skip") {
        skippedCount += 1;
        continue;
      }
      const renamed = buildUniquePresetName(rawName, usedNameKeys);
      const renamedKey = normalizeToneCurveNameKey(renamed);
      const created: ToneCurvePreset = {
        id: mintPresetId(),
        name: renamed,
        note,
        curve: checked.curve,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      indexByNameKey.set(renamedKey, nextPresets.length);
      usedNameKeys.add(renamedKey);
      nextPresets.push(created);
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
        const existing = nextPresets[existingIdx];
        nextPresets[existingIdx] = {
          ...existing,
          name: existing.name,
          note,
          curve: checked.curve,
          updatedAt: nowIso,
        };
        if (incomingFav) nextFavSet.add(existing.id);
        overwrittenCount += 1;
        continue;
      }
      const renamed = buildUniquePresetName(rawName, usedNameKeys);
      const renamedKey = normalizeToneCurveNameKey(renamed);
      const created: ToneCurvePreset = {
        id: mintPresetId(),
        name: renamed,
        note,
        curve: checked.curve,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      indexByNameKey.set(renamedKey, nextPresets.length);
      usedNameKeys.add(renamedKey);
      nextPresets.push(created);
      if (incomingFav) nextFavSet.add(created.id);
      addedCount += 1;
      renamedCount += 1;
      continue;
    }

    const created: ToneCurvePreset = {
      id: mintPresetId(),
      name: rawName,
      note,
      curve: checked.curve,
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    indexByNameKey.set(nameKey, nextPresets.length);
    usedNameKeys.add(nameKey);
    nextPresets.push(created);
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

let currentSnapshot: ToneCurvePresetStoreSnapshot = {
  presets: initialPersisted.presets,
  favoriteIds: initialPersisted.favoriteIds,
  clipboard: null,
};

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) listener();
}

function commitSnapshot(
  next: ToneCurvePresetStoreSnapshot,
  persist = true,
): ToneCurvePresetStoreSnapshot {
  if (next === currentSnapshot) return currentSnapshot;
  currentSnapshot = next;
  if (persist) writePersistedState(currentSnapshot);
  emitChange();
  return currentSnapshot;
}

export function getToneCurvePresetStoreSnapshot(): ToneCurvePresetStoreSnapshot {
  return currentSnapshot;
}

export function subscribeToneCurvePresetStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useToneCurvePresetStore(): ToneCurvePresetStoreSnapshot {
  return useSyncExternalStore(
    subscribeToneCurvePresetStore,
    getToneCurvePresetStoreSnapshot,
    getToneCurvePresetStoreSnapshot,
  );
}

export const toneCurvePresetActions = {
  savePreset(input: {
    readonly name: string;
    readonly note?: string;
    readonly curve: ToneCurveState;
    readonly favorite?: boolean;
  }): SaveToneCurvePresetResult {
    const cleanName = sanitizeToneCurveText(input.name, TONE_CURVE_PRESET_NAME_MAX);
    if (!cleanName) return { ok: false, error: "カーブ名を入力してください。" };
    const nameKey = normalizeToneCurveNameKey(cleanName);
    if (RESERVED_PRESET_NAME_KEYS.has(nameKey)) {
      return { ok: false, error: "既定のひな形名と同じ名前は使用できません。" };
    }
    if (currentSnapshot.presets.some((p) => normalizeToneCurveNameKey(p.name) === nameKey)) {
      return { ok: false, error: "同じ名前の自作カーブがすでに存在します。" };
    }

    const nowIso = new Date().toISOString();
    const preset: ToneCurvePreset = {
      id: mintPresetId(),
      name: cleanName,
      note: sanitizeToneCurveText(input.note ?? "", TONE_CURVE_PRESET_NOTE_MAX),
      curve: cloneToneCurveState(input.curve),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    commitSnapshot({
      ...currentSnapshot,
      presets: [...currentSnapshot.presets, preset],
      favoriteIds: input.favorite
        ? [...currentSnapshot.favoriteIds, preset.id]
        : currentSnapshot.favoriteIds,
    });
    return { ok: true, preset };
  },

  deletePreset(id: string): boolean {
    if (!currentSnapshot.presets.some((p) => p.id === id)) return false;
    commitSnapshot({
      ...currentSnapshot,
      presets: currentSnapshot.presets.filter((p) => p.id !== id),
      favoriteIds: currentSnapshot.favoriteIds.filter((favId) => favId !== id),
    });
    return true;
  },

  toggleFavorite(id: string): boolean {
    if (!currentSnapshot.presets.some((p) => p.id === id)) return false;
    const favSet = new Set(currentSnapshot.favoriteIds);
    if (favSet.has(id)) favSet.delete(id);
    else favSet.add(id);
    const validIds = new Set(currentSnapshot.presets.map((p) => p.id));
    commitSnapshot({
      ...currentSnapshot,
      favoriteIds: [...favSet].filter((favId) => validIds.has(favId)),
    });
    return true;
  },

  copyCurve(curve: ToneCurveState): ToneCurveState {
    const cloned = cloneToneCurveState(curve);
    commitSnapshot({ ...currentSnapshot, clipboard: cloned }, false);
    return cloned;
  },

  pasteCurve(): ToneCurveState | null {
    if (!currentSnapshot.clipboard) return null;
    return cloneToneCurveState(currentSnapshot.clipboard);
  },

  exportToJson(): ExportToneCurvePresetsResult {
    return exportToneCurvePresetsToJson(currentSnapshot.presets, currentSnapshot.favoriteIds);
  },

  importFromJson(rawJson: string, policy: ToneCurveConflictPolicy): ImportToneCurvePresetsResult {
    const res = importToneCurvePresetsFromJson(
      rawJson,
      currentSnapshot.presets,
      currentSnapshot.favoriteIds,
      policy,
    );
    if (res.ok && (res.addedCount > 0 || res.overwrittenCount > 0)) {
      commitSnapshot({
        ...currentSnapshot,
        presets: res.presets,
        favoriteIds: res.favoriteIds,
      });
    }
    return res;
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
