import { useSyncExternalStore } from "react";
import {
  getStudioLutPack,
  type ParsedLut,
  parseCubeLut,
  STUDIO_LUT_CATALOG,
  serializeCubeLut,
} from "./lutCubeEngine";

export const LUT_PRESET_STORAGE_KEY = "shitateya.lut_browser_presets.v1";
export const LUT_COLLECTION_SCHEMA = "shitateya.lut-collection.v1" as const;
const MAX_LUT_HISTORY_DEPTH = 20;

export type LutSortMode = "default" | "name_asc" | "recent_desc" | "favorite_first";
export type LutCollectionDuplicateMode = "skip" | "overwrite" | "duplicate";

export interface LutCollectionBuiltinRecord {
  id: string;
  favorite: boolean;
  note: string;
}

export interface LutCollectionCustomRecord {
  title: string;
  description: string;
  note: string;
  favorite: boolean;
  cubeText: string;
}

export interface LutCollectionDocument {
  schema: typeof LUT_COLLECTION_SCHEMA;
  exportedAtIso: string;
  builtins: LutCollectionBuiltinRecord[];
  customLuts: LutCollectionCustomRecord[];
}

export interface LutCollectionImportSummary {
  readonly added: number;
  readonly updated: number;
  readonly skipped: number;
  readonly invalid: number;
}

export interface LutHistoryStep {
  readonly label: string;
  readonly before: LutSnapshot;
  readonly after: LutSnapshot;
}

interface LutSnapshot {
  readonly customLuts: ParsedLut[];
  readonly favoriteIds: string[];
  readonly recentUsedAt: Record<string, number>;
  readonly usageNotes: Record<string, string>;
  readonly deletedParentIds: string[];
  readonly titleOverrides: Record<string, string>;
}

interface PersistedCustomLutRecord {
  id: string;
  title: string;
  description?: string;
  cubeText: string;
}

interface PersistedLutPresetData {
  version: 1;
  favoriteIds: string[];
  recentUsedAt: Record<string, number>;
  usageNotes: Record<string, string>;
  customLuts: PersistedCustomLutRecord[];
  deletedParentIds: string[];
  titleOverrides: Record<string, string>;
}

export interface LutPresetStoreState {
  readonly initialized: boolean;
  readonly favoriteIds: string[];
  readonly recentUsedAt: Record<string, number>;
  readonly usageNotes: Record<string, string>;
  readonly customLuts: ParsedLut[];
  readonly deletedParentIds: string[];
  readonly titleOverrides: Record<string, string>;
  readonly historyPast: LutHistoryStep[];
  readonly historyFuture: LutHistoryStep[];
}

export interface LutMutationOutcome {
  readonly ok: boolean;
  readonly message: string;
  readonly lut?: ParsedLut;
}

export interface LutCollectionImportOutcome {
  readonly ok: boolean;
  readonly message: string;
  readonly summary: LutCollectionImportSummary;
}

export const BUILTIN_LUT_IDS: ReadonlySet<string> = new Set(
  STUDIO_LUT_CATALOG.map((meta) => meta.id),
);

const BUILTIN_LABELS_MAP = new Map<string, string>(
  STUDIO_LUT_CATALOG.map((meta) => [meta.id, meta.label]),
);

const BUILTIN_CONFLICT_NAMES: ReadonlySet<string> = new Set(
  STUDIO_LUT_CATALOG.flatMap((meta) => [
    meta.title.trim().toLowerCase(),
    meta.label.trim().toLowerCase(),
  ]),
);

export function normalizeLutTitle(raw: string): string {
  return raw.trim();
}

export function isBuiltinLutId(lutId: string): boolean {
  return BUILTIN_LUT_IDS.has(lutId);
}

function cloneLut(lut: ParsedLut): ParsedLut {
  return {
    ...lut,
    domainMin: [lut.domainMin[0], lut.domainMin[1], lut.domainMin[2]],
    domainMax: [lut.domainMax[0], lut.domainMax[1], lut.domainMax[2]],
    data: new Float32Array(lut.data),
  };
}

function makeSnapshot(s: LutPresetStoreState): LutSnapshot {
  return {
    customLuts: s.customLuts.map(cloneLut),
    favoriteIds: [...s.favoriteIds],
    recentUsedAt: { ...s.recentUsedAt },
    usageNotes: { ...s.usageNotes },
    deletedParentIds: [...s.deletedParentIds],
    titleOverrides: { ...s.titleOverrides },
  };
}

function normalizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeRecentMap(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    if (!key) continue;
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      out[key] = Math.round(v);
    }
  }
  return out;
}

function normalizeNotesMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    if (!key || typeof v !== "string") continue;
    const trimmed = v.trim();
    if (trimmed) out[key] = trimmed;
  }
  return out;
}

function normalizeTitleOverrides(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim();
    if (!key || isBuiltinLutId(key) || typeof v !== "string") continue;
    const trimmed = v.trim();
    if (trimmed) out[key] = trimmed;
  }
  return out;
}

export function loadPersistedLutPresetState(): Omit<
  LutPresetStoreState,
  "initialized" | "historyPast" | "historyFuture"
> {
  const empty = {
    favoriteIds: [] as string[],
    recentUsedAt: {} as Record<string, number>,
    usageNotes: {} as Record<string, string>,
    customLuts: [] as ParsedLut[],
    deletedParentIds: [] as string[],
    titleOverrides: {} as Record<string, string>,
  };
  if (typeof globalThis === "undefined") return empty;
  const storage = (globalThis as { localStorage?: Storage }).localStorage;
  if (!storage) return empty;
  try {
    const raw = storage.getItem(LUT_PRESET_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return empty;

    const customLuts: ParsedLut[] = [];
    const seenCustomIds = new Set<string>();
    if (Array.isArray(parsed.customLuts)) {
      for (const item of parsed.customLuts) {
        if (!item || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const id = typeof rec.id === "string" ? rec.id.trim() : "";
        const title = typeof rec.title === "string" ? rec.title.trim() : "";
        const cubeText = typeof rec.cubeText === "string" ? rec.cubeText : "";
        if (!id || isBuiltinLutId(id) || seenCustomIds.has(id) || !title || !cubeText) continue;
        const result = parseCubeLut(cubeText, {
          id,
          fallbackTitle: title,
          source: "custom",
          category: "custom",
          description: typeof rec.description === "string" ? rec.description.trim() : undefined,
        });
        if (!result.ok) continue;
        seenCustomIds.add(id);
        customLuts.push({ ...result.lut, title });
      }
    }

    return {
      favoriteIds: normalizeStringArray(parsed.favoriteIds),
      recentUsedAt: normalizeRecentMap(parsed.recentUsedAt),
      usageNotes: normalizeNotesMap(parsed.usageNotes),
      customLuts,
      deletedParentIds: normalizeStringArray(parsed.deletedParentIds).filter(
        (id) => !isBuiltinLutId(id),
      ),
      titleOverrides: normalizeTitleOverrides(parsed.titleOverrides),
    };
  } catch {
    return empty;
  }
}

function persistState(s: LutPresetStoreState): void {
  if (typeof globalThis === "undefined") return;
  const storage = (globalThis as { localStorage?: Storage }).localStorage;
  if (!storage) return;
  try {
    const payload: PersistedLutPresetData = {
      version: 1,
      favoriteIds: s.favoriteIds,
      recentUsedAt: s.recentUsedAt,
      usageNotes: s.usageNotes,
      customLuts: s.customLuts.map((lut) => ({
        id: lut.id,
        title: lut.title,
        description: lut.description,
        cubeText: serializeCubeLut(lut),
      })),
      deletedParentIds: s.deletedParentIds,
      titleOverrides: s.titleOverrides,
    };
    storage.setItem(LUT_PRESET_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private-mode errors safely.
  }
}

export function pruneOrphanedLutIds(
  ids: readonly string[],
  validLutIdSet: ReadonlySet<string>,
): string[] {
  return normalizeStringArray(ids).filter((id) => validLutIdSet.has(id));
}

export function mergeParentAndStoreCustomLuts(
  parentCustomLuts: readonly ParsedLut[],
  storeState: Pick<LutPresetStoreState, "customLuts" | "deletedParentIds" | "titleOverrides">,
): ParsedLut[] {
  const deletedSet = new Set(storeState.deletedParentIds);
  const byId = new Map<string, ParsedLut>();

  for (const lut of storeState.customLuts) {
    byId.set(lut.id, lut);
  }
  for (const lut of parentCustomLuts) {
    if (deletedSet.has(lut.id)) continue;
    if (!byId.has(lut.id)) {
      const overrideTitle = storeState.titleOverrides[lut.id];
      byId.set(lut.id, overrideTitle ? { ...lut, title: overrideTitle } : lut);
    }
  }
  return Array.from(byId.values());
}

export function checkLutTitleConflict(
  rawTitle: string,
  excludeId: string | null,
  customLuts: readonly ParsedLut[],
): "empty" | "builtin" | "duplicate" | null {
  const normalized = normalizeLutTitle(rawTitle).toLowerCase();
  if (!normalized) return "empty";
  if (BUILTIN_CONFLICT_NAMES.has(normalized)) return "builtin";
  for (const lut of customLuts) {
    if (excludeId && lut.id === excludeId) continue;
    if (lut.title.trim().toLowerCase() === normalized) return "duplicate";
  }
  return null;
}

function buildUniqueCopyTitle(baseTitle: string, existingCustomLuts: readonly ParsedLut[]): string {
  const taken = new Set(existingCustomLuts.map((item) => item.title.trim().toLowerCase()));
  let candidate = `${baseTitle}（コピー）`;
  let counter = 2;
  while (
    taken.has(candidate.toLowerCase()) ||
    BUILTIN_CONFLICT_NAMES.has(candidate.toLowerCase())
  ) {
    candidate = `${baseTitle}（コピー ${counter}）`;
    counter += 1;
  }
  return candidate;
}

function buildSlugId(title: string, takenIds: ReadonlySet<string>): string {
  const base =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "custom-lut";
  let candidate = `custom-${base}`;
  let suffix = 2;
  while (takenIds.has(candidate) || isBuiltinLutId(candidate)) {
    candidate = `custom-${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export function filterAndSortLuts(
  allLuts: readonly ParsedLut[],
  options: {
    category: "all" | ParsedLut["category"];
    searchQuery: string;
    sortBy: LutSortMode;
    onlyFavorites: boolean;
    favoriteIdSet: ReadonlySet<string>;
    recentUsedAt: Readonly<Record<string, number>>;
    usageNotes: Readonly<Record<string, string>>;
  },
): ParsedLut[] {
  const query = options.searchQuery.trim().toLowerCase();

  const filtered = allLuts.filter((lut) => {
    if (options.category !== "all" && lut.category !== options.category) return false;
    if (options.onlyFavorites && !options.favoriteIdSet.has(lut.id)) return false;
    if (!query) return true;

    const displayLabel = BUILTIN_LABELS_MAP.get(lut.id) ?? lut.title;
    const note = options.usageNotes[lut.id] ?? "";
    const haystack = [displayLabel, lut.title, lut.description ?? "", note].join(" ").toLowerCase();
    return haystack.includes(query);
  });

  if (options.sortBy === "default") return filtered;

  return [...filtered].sort((a, b) => {
    if (options.sortBy === "favorite_first") {
      const aFav = options.favoriteIdSet.has(a.id) ? 1 : 0;
      const bFav = options.favoriteIdSet.has(b.id) ? 1 : 0;
      if (bFav !== aFav) return bFav - aFav;
      return 0;
    }
    if (options.sortBy === "recent_desc") {
      const aTime = options.recentUsedAt[a.id] ?? 0;
      const bTime = options.recentUsedAt[b.id] ?? 0;
      if (bTime !== aTime) return bTime - aTime;
      return 0;
    }
    const aLabel = BUILTIN_LABELS_MAP.get(a.id) ?? a.title;
    const bLabel = BUILTIN_LABELS_MAP.get(b.id) ?? b.title;
    return aLabel.localeCompare(bLabel, "ja");
  });
}

export function exportLutCollectionToJson(params: {
  customLuts: readonly ParsedLut[];
  favoriteIds: readonly string[];
  usageNotes: Readonly<Record<string, string>>;
  exportedAtIso?: string;
}): string {
  const favSet = new Set(params.favoriteIds);
  const builtins: LutCollectionBuiltinRecord[] = [];
  for (const meta of STUDIO_LUT_CATALOG) {
    const favorite = favSet.has(meta.id);
    const note = (params.usageNotes[meta.id] ?? "").trim();
    if (favorite || note) {
      builtins.push({ id: meta.id, favorite, note });
    }
  }

  const customRecords: LutCollectionCustomRecord[] = params.customLuts.map((lut) => ({
    title: lut.title,
    description: lut.description ?? "",
    note: (params.usageNotes[lut.id] ?? "").trim(),
    favorite: favSet.has(lut.id),
    cubeText: serializeCubeLut(lut),
  }));

  const doc: LutCollectionDocument = {
    schema: LUT_COLLECTION_SCHEMA,
    exportedAtIso: params.exportedAtIso ?? new Date().toISOString(),
    builtins,
    customLuts: customRecords,
  };
  return JSON.stringify(doc, null, 2);
}

export interface PlannedLutCollectionImport {
  readonly ok: boolean;
  readonly errorMessage: string | null;
  readonly summary: LutCollectionImportSummary;
  readonly builtinUpdates: readonly LutCollectionBuiltinRecord[];
  readonly customOps: readonly (
    | {
        readonly action: "add";
        readonly lut: ParsedLut;
        readonly note: string;
        readonly favorite: boolean;
      }
    | {
        readonly action: "overwrite";
        readonly targetId: string;
        readonly lut: ParsedLut;
        readonly note: string;
        readonly favorite: boolean;
      }
    | { readonly action: "skip" }
  )[];
}

export function parseAndPlanLutCollectionImport(
  rawJson: string,
  existingCustomLuts: readonly ParsedLut[],
  duplicateMode: LutCollectionDuplicateMode,
): PlannedLutCollectionImport {
  const trimmed = rawJson.trim();
  if (!trimmed) {
    return {
      ok: false,
      errorMessage: "取り込む JSON データが空です。",
      summary: { added: 0, updated: 0, skipped: 0, invalid: 0 },
      builtinUpdates: [],
      customOps: [],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return {
      ok: false,
      errorMessage: "JSON の形式が正しくありません。括弧や引用符を確認してください。",
      summary: { added: 0, updated: 0, skipped: 0, invalid: 0 },
      builtinUpdates: [],
      customOps: [],
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      ok: false,
      errorMessage: "LUT コレクション JSON の形式が正しくありません。",
      summary: { added: 0, updated: 0, skipped: 0, invalid: 0 },
      builtinUpdates: [],
      customOps: [],
    };
  }

  const doc = parsed as Record<string, unknown>;
  if (doc.schema !== LUT_COLLECTION_SCHEMA) {
    return {
      ok: false,
      errorMessage:
        "対応していないコレクション形式です。LUT パネルから書き出した JSON を使用してください。",
      summary: { added: 0, updated: 0, skipped: 0, invalid: 0 },
      builtinUpdates: [],
      customOps: [],
    };
  }

  const builtinUpdates: LutCollectionBuiltinRecord[] = [];
  let added = 0;
  let updated = 0;
  let skipped = 0;
  let invalid = 0;

  if (Array.isArray(doc.builtins)) {
    const seenBuiltin = new Set<string>();
    for (const item of doc.builtins) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        invalid += 1;
        continue;
      }
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === "string" ? rec.id.trim() : "";
      if (!isBuiltinLutId(id) || seenBuiltin.has(id)) {
        invalid += 1;
        continue;
      }
      seenBuiltin.add(id);
      builtinUpdates.push({
        id,
        favorite: rec.favorite === true,
        note: typeof rec.note === "string" ? rec.note.trim() : "",
      });
      updated += 1;
    }
  }

  const existingByTitle = new Map<string, ParsedLut>();
  const takenIds = new Set<string>(existingCustomLuts.map((item) => item.id));
  const virtualList = [...existingCustomLuts];
  for (const lut of existingCustomLuts) {
    existingByTitle.set(lut.title.trim().toLowerCase(), lut);
  }

  const customOps: PlannedLutCollectionImport["customOps"][number][] = [];

  if (Array.isArray(doc.customLuts)) {
    for (const item of doc.customLuts) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        invalid += 1;
        continue;
      }
      const rec = item as Record<string, unknown>;
      const rawTitle = typeof rec.title === "string" ? rec.title.trim() : "";
      const cubeText = typeof rec.cubeText === "string" ? rec.cubeText : "";
      const description = typeof rec.description === "string" ? rec.description.trim() : "";
      const note = typeof rec.note === "string" ? rec.note.trim() : "";
      const favorite = rec.favorite === true;

      if (!rawTitle || !cubeText.trim()) {
        invalid += 1;
        continue;
      }

      const parsedCube = parseCubeLut(cubeText, {
        fallbackTitle: rawTitle,
        source: "custom",
        category: "custom",
        description: description || undefined,
      });

      if (!parsedCube.ok) {
        invalid += 1;
        continue;
      }

      const titleKey = rawTitle.toLowerCase();
      const existing = existingByTitle.get(titleKey);
      const conflictsBuiltin = BUILTIN_CONFLICT_NAMES.has(titleKey);

      if (!existing && !conflictsBuiltin) {
        const id = buildSlugId(rawTitle, takenIds);
        takenIds.add(id);
        const lut: ParsedLut = { ...parsedCube.lut, id, title: rawTitle };
        existingByTitle.set(titleKey, lut);
        virtualList.push(lut);
        customOps.push({ action: "add", lut, note, favorite });
        added += 1;
        continue;
      }

      if (duplicateMode === "skip" && existing) {
        customOps.push({ action: "skip" });
        skipped += 1;
        continue;
      }

      if (duplicateMode === "overwrite" && existing) {
        const lut: ParsedLut = { ...parsedCube.lut, id: existing.id, title: rawTitle };
        customOps.push({ action: "overwrite", targetId: existing.id, lut, note, favorite });
        updated += 1;
        continue;
      }

      const copyTitle = buildUniqueCopyTitle(rawTitle, virtualList);
      const copyId = buildSlugId(copyTitle, takenIds);
      takenIds.add(copyId);
      const lut: ParsedLut = { ...parsedCube.lut, id: copyId, title: copyTitle };
      existingByTitle.set(copyTitle.toLowerCase(), lut);
      virtualList.push(lut);
      customOps.push({ action: "add", lut, note, favorite });
      added += 1;
    }
  }

  if (builtinUpdates.length === 0 && customOps.length === 0) {
    return {
      ok: false,
      errorMessage:
        invalid > 0
          ? `有効なデータがありませんでした（無効 ${invalid} 件）。`
          : "取り込み対象のデータが 0 件です。",
      summary: { added: 0, updated: 0, skipped: 0, invalid },
      builtinUpdates: [],
      customOps: [],
    };
  }

  return {
    ok: true,
    errorMessage: null,
    summary: { added, updated, skipped, invalid },
    builtinUpdates,
    customOps,
  };
}

// --- External Store ---

type Listener = () => void;
const listeners = new Set<Listener>();

function createInitialStoreState(): LutPresetStoreState {
  return {
    initialized: false,
    favoriteIds: [],
    recentUsedAt: {},
    usageNotes: {},
    customLuts: [],
    deletedParentIds: [],
    titleOverrides: {},
    historyPast: [],
    historyFuture: [],
  };
}

let state: LutPresetStoreState = createInitialStoreState();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commit(updater: (prev: LutPresetStoreState) => LutPresetStoreState, persist = true): void {
  const next = updater(state);
  if (next === state) return;
  state = next;
  if (persist) persistState(state);
  emit();
}

function pushHistory(past: readonly LutHistoryStep[], step: LutHistoryStep): LutHistoryStep[] {
  const next = [...past, step];
  return next.length > MAX_LUT_HISTORY_DEPTH
    ? next.slice(next.length - MAX_LUT_HISTORY_DEPTH)
    : next;
}

export function subscribeLutPresets(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getLutPresetState(): LutPresetStoreState {
  return state;
}

export function useLutPresetState(): LutPresetStoreState {
  return useSyncExternalStore(subscribeLutPresets, getLutPresetState, getLutPresetState);
}

export const lutPresetActions = {
  ensureInitialized(): void {
    if (state.initialized) return;
    const loaded = loadPersistedLutPresetState();
    const validIds = new Set([
      ...getStudioLutPack().map((l) => l.id),
      ...loaded.customLuts.map((l) => l.id),
    ]);
    state = {
      initialized: true,
      favoriteIds: pruneOrphanedLutIds(loaded.favoriteIds, validIds),
      recentUsedAt: loaded.recentUsedAt,
      usageNotes: loaded.usageNotes,
      customLuts: loaded.customLuts,
      deletedParentIds: loaded.deletedParentIds,
      titleOverrides: loaded.titleOverrides,
      historyPast: [],
      historyFuture: [],
    };
    emit();
  },

  resetStore(loadFromStorage = false): void {
    if (loadFromStorage) {
      const loaded = loadPersistedLutPresetState();
      state = {
        initialized: true,
        ...loaded,
        historyPast: [],
        historyFuture: [],
      };
    } else {
      state = createInitialStoreState();
    }
    emit();
  },

  toggleFavorite(lutId: string): void {
    if (!lutId.trim()) return;
    commit((prev) => {
      const exists = prev.favoriteIds.includes(lutId);
      const nextFavs = exists
        ? prev.favoriteIds.filter((id) => id !== lutId)
        : [...prev.favoriteIds, lutId];
      return { ...prev, initialized: true, favoriteIds: nextFavs };
    });
  },

  recordUsed(lutId: string, timestampMs = Date.now()): void {
    if (!lutId.trim()) return;
    commit((prev) => ({
      ...prev,
      initialized: true,
      recentUsedAt: { ...prev.recentUsedAt, [lutId]: Math.max(1, Math.round(timestampMs)) },
    }));
  },

  setUsageNote(lutId: string, rawNote: string): void {
    if (!lutId.trim()) return;
    const trimmed = rawNote.trim();
    commit((prev) => {
      const nextNotes = { ...prev.usageNotes };
      if (trimmed) nextNotes[lutId] = trimmed;
      else delete nextNotes[lutId];
      return { ...prev, initialized: true, usageNotes: nextNotes };
    });
  },

  registerImportedCustomLut(lut: ParsedLut): void {
    commit((prev) => {
      const exists = prev.customLuts.some((item) => item.id === lut.id);
      const nextCustom = exists
        ? prev.customLuts.map((item) => (item.id === lut.id ? cloneLut(lut) : item))
        : [cloneLut(lut), ...prev.customLuts];
      return {
        ...prev,
        initialized: true,
        customLuts: nextCustom,
        deletedParentIds: prev.deletedParentIds.filter((id) => id !== lut.id),
      };
    });
  },

  renameCustomLut(
    lutId: string,
    rawNewTitle: string,
    mergedCustomLuts: readonly ParsedLut[],
  ): LutMutationOutcome {
    if (isBuiltinLutId(lutId)) {
      return { ok: false, message: "標準ルックの名前は変更できません。" };
    }
    const target = mergedCustomLuts.find((item) => item.id === lutId);
    if (!target) {
      return { ok: false, message: "対象の独自ルックが見つかりません。" };
    }
    const conflict = checkLutTitleConflict(rawNewTitle, lutId, mergedCustomLuts);
    if (conflict === "empty") {
      return { ok: false, message: "ルック名を入力してください。" };
    }
    if (conflict === "builtin") {
      return { ok: false, message: "標準ルックと同じ名前は使用できません。" };
    }
    if (conflict === "duplicate") {
      return { ok: false, message: "同じ名前の独自ルックがすでに存在します。" };
    }

    const nextTitle = normalizeLutTitle(rawNewTitle);
    const before = makeSnapshot(state);
    const renamed: ParsedLut = { ...cloneLut(target), title: nextTitle };

    commit((prev) => {
      const existsInStore = prev.customLuts.some((item) => item.id === lutId);
      const nextCustom = existsInStore
        ? prev.customLuts.map((item) => (item.id === lutId ? renamed : item))
        : [renamed, ...prev.customLuts];
      const nextOverrides = { ...prev.titleOverrides, [lutId]: nextTitle };
      const after: LutSnapshot = {
        ...makeSnapshot({ ...prev, customLuts: nextCustom, titleOverrides: nextOverrides }),
      };
      return {
        ...prev,
        initialized: true,
        customLuts: nextCustom,
        titleOverrides: nextOverrides,
        historyPast: pushHistory(prev.historyPast, {
          label: `独自ルック改名「${nextTitle}」`,
          before,
          after,
        }),
        historyFuture: [],
      };
    });

    return { ok: true, message: `「${nextTitle}」へ名前を変更しました。`, lut: renamed };
  },

  duplicateCustomLut(
    target: ParsedLut,
    mergedCustomLuts: readonly ParsedLut[],
  ): LutMutationOutcome {
    const baseTitle = BUILTIN_LABELS_MAP.get(target.id) ?? target.title;
    const copyTitle = buildUniqueCopyTitle(baseTitle, mergedCustomLuts);
    const takenIds = new Set(mergedCustomLuts.map((item) => item.id));
    const copyId = buildSlugId(copyTitle, takenIds);
    const copied: ParsedLut = {
      ...cloneLut(target),
      id: copyId,
      title: copyTitle,
      source: "custom",
      category: "custom",
    };

    const before = makeSnapshot(state);
    commit((prev) => {
      const nextCustom = [copied, ...prev.customLuts];
      const note = prev.usageNotes[target.id];
      const nextNotes = note ? { ...prev.usageNotes, [copyId]: note } : prev.usageNotes;
      const after: LutSnapshot = makeSnapshot({
        ...prev,
        customLuts: nextCustom,
        usageNotes: nextNotes,
      });
      return {
        ...prev,
        initialized: true,
        customLuts: nextCustom,
        usageNotes: nextNotes,
        historyPast: pushHistory(prev.historyPast, {
          label: `独自ルック複製「${copyTitle}」`,
          before,
          after,
        }),
        historyFuture: [],
      };
    });

    return { ok: true, message: `「${copyTitle}」を複製しました。`, lut: copied };
  },

  deleteCustomLut(lutId: string, mergedCustomLuts: readonly ParsedLut[]): LutMutationOutcome {
    if (isBuiltinLutId(lutId)) {
      return { ok: false, message: "標準ルック（6種）は保護されているため削除できません。" };
    }
    const target = mergedCustomLuts.find((item) => item.id === lutId);
    if (!target) {
      return { ok: false, message: "削除対象の独自ルックが見つかりません。" };
    }

    const before = makeSnapshot({
      ...state,
      // Ensure target snapshot is captured even if originally supplied by parent props
      customLuts: state.customLuts.some((item) => item.id === lutId)
        ? state.customLuts
        : [cloneLut(target), ...state.customLuts],
    });

    commit((prev) => {
      const nextCustom = prev.customLuts.filter((item) => item.id !== lutId);
      const nextFavs = prev.favoriteIds.filter((id) => id !== lutId);
      const nextNotes = { ...prev.usageNotes };
      delete nextNotes[lutId];
      const nextRecent = { ...prev.recentUsedAt };
      delete nextRecent[lutId];
      const nextDeleted = prev.deletedParentIds.includes(lutId)
        ? prev.deletedParentIds
        : [...prev.deletedParentIds, lutId];
      const nextOverrides = { ...prev.titleOverrides };
      delete nextOverrides[lutId];

      const after: LutSnapshot = makeSnapshot({
        ...prev,
        customLuts: nextCustom,
        favoriteIds: nextFavs,
        usageNotes: nextNotes,
        recentUsedAt: nextRecent,
        deletedParentIds: nextDeleted,
        titleOverrides: nextOverrides,
      });

      return {
        ...prev,
        initialized: true,
        customLuts: nextCustom,
        favoriteIds: nextFavs,
        usageNotes: nextNotes,
        recentUsedAt: nextRecent,
        deletedParentIds: nextDeleted,
        titleOverrides: nextOverrides,
        historyPast: pushHistory(prev.historyPast, {
          label: `独自ルック削除「${target.title}」`,
          before,
          after,
        }),
        historyFuture: [],
      };
    });

    return { ok: true, message: `「${target.title}」を削除しました（「元に戻す」で復元可能）。` };
  },

  importCollectionPack(
    rawJson: string,
    duplicateMode: LutCollectionDuplicateMode,
    mergedCustomLuts: readonly ParsedLut[],
  ): LutCollectionImportOutcome {
    const plan = parseAndPlanLutCollectionImport(rawJson, mergedCustomLuts, duplicateMode);
    if (!plan.ok) {
      return {
        ok: false,
        message: plan.errorMessage ?? "コレクションの取り込みに失敗しました。",
        summary: plan.summary,
      };
    }

    const before = makeSnapshot(state);
    commit((prev) => {
      const nextCustom = [...prev.customLuts];
      const nextFavSet = new Set(prev.favoriteIds);
      const nextNotes = { ...prev.usageNotes };
      const nextDeleted = new Set(prev.deletedParentIds);
      const nextOverrides = { ...prev.titleOverrides };

      for (const b of plan.builtinUpdates) {
        if (b.favorite) nextFavSet.add(b.id);
        if (b.note) nextNotes[b.id] = b.note;
      }

      for (const op of plan.customOps) {
        if (op.action === "skip") continue;
        if (op.action === "overwrite") {
          const idx = nextCustom.findIndex((item) => item.id === op.targetId);
          if (idx >= 0) nextCustom[idx] = cloneLut(op.lut);
          else nextCustom.unshift(cloneLut(op.lut));
          nextDeleted.delete(op.targetId);
          if (op.favorite) nextFavSet.add(op.targetId);
          if (op.note) nextNotes[op.targetId] = op.note;
          continue;
        }
        nextCustom.unshift(cloneLut(op.lut));
        if (op.favorite) nextFavSet.add(op.lut.id);
        if (op.note) nextNotes[op.lut.id] = op.note;
      }

      const after: LutSnapshot = makeSnapshot({
        ...prev,
        customLuts: nextCustom,
        favoriteIds: Array.from(nextFavSet),
        usageNotes: nextNotes,
        deletedParentIds: Array.from(nextDeleted),
        titleOverrides: nextOverrides,
      });

      return {
        ...prev,
        initialized: true,
        customLuts: after.customLuts,
        favoriteIds: after.favoriteIds,
        usageNotes: after.usageNotes,
        deletedParentIds: after.deletedParentIds,
        titleOverrides: after.titleOverrides,
        historyPast: pushHistory(prev.historyPast, {
          label: `コレクション取込（追加${plan.summary.added}/更新${plan.summary.updated}）`,
          before,
          after,
        }),
        historyFuture: [],
      };
    });

    const { added, updated, skipped, invalid } = plan.summary;
    return {
      ok: true,
      message: `コレクション取込完了: 追加 ${added} 件 / 更新 ${updated} 件 / スキップ ${skipped} 件 / 無効 ${invalid} 件`,
      summary: plan.summary,
    };
  },

  undo(): boolean {
    if (state.historyPast.length === 0) return false;
    const step = state.historyPast[state.historyPast.length - 1];
    const remainingPast = state.historyPast.slice(0, -1);
    commit((prev) => ({
      ...prev,
      customLuts: step.before.customLuts.map(cloneLut),
      favoriteIds: [...step.before.favoriteIds],
      recentUsedAt: { ...step.before.recentUsedAt },
      usageNotes: { ...step.before.usageNotes },
      deletedParentIds: [...step.before.deletedParentIds],
      titleOverrides: { ...step.before.titleOverrides },
      historyPast: remainingPast,
      historyFuture: [step, ...prev.historyFuture],
    }));
    return true;
  },

  redo(): boolean {
    if (state.historyFuture.length === 0) return false;
    const step = state.historyFuture[0];
    const remainingFuture = state.historyFuture.slice(1);
    commit((prev) => ({
      ...prev,
      customLuts: step.after.customLuts.map(cloneLut),
      favoriteIds: [...step.after.favoriteIds],
      recentUsedAt: { ...step.after.recentUsedAt },
      usageNotes: { ...step.after.usageNotes },
      deletedParentIds: [...step.after.deletedParentIds],
      titleOverrides: { ...step.after.titleOverrides },
      historyPast: [...prev.historyPast, step],
      historyFuture: remainingFuture,
    }));
    return true;
  },
};
