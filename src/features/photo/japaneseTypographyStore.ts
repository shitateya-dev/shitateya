import { useSyncExternalStore } from "react";
import {
  applyTypographyPreset,
  areTypographyConfigsEqual,
  cloneTypographyConfig,
  createDefaultTypographyConfig,
  importTypographyPackJson,
  isForbiddenTypographyKey,
  type JapaneseTypographyConfig,
  JTYPO_MAX_STORAGE_BYTES,
  JTYPO_MAX_STORAGE_DEPTH,
  JTYPO_MAX_STORAGE_NODES,
  JTYPO_STORAGE_SCHEMA,
  JTYPO_UNDO_LIMIT,
  normalizeTypographyProjectId,
  scanStrictJsonText,
  type TypographyPresetId,
  type ValidationResult,
  validateTypographyConfig,
} from "./japaneseTypographyEngine";

export const JTYPO_STORAGE_KEY = "shitateya.japaneseTypography.v1";
export const JTYPO_DEFAULT_PROJECT_ID = "__default__";

interface QuarantinedProjectEntry {
  readonly __quarantined: true;
  readonly raw: unknown;
  readonly reason: string;
}

interface TypographyHistoryEntry {
  readonly config: JapaneseTypographyConfig;
  readonly updatedAt: string;
}

interface ProjectBucket {
  config: JapaneseTypographyConfig;
  updatedAt: string;
  undoStack: TypographyHistoryEntry[];
  redoStack: TypographyHistoryEntry[];
  quarantined: QuarantinedProjectEntry | null;
}

export interface JapaneseTypographyProjectSnapshot {
  readonly projectId: string;
  readonly config: JapaneseTypographyConfig;
  readonly updatedAt: string;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly quarantineReason: string | null;
  readonly storageCorrupted: boolean;
  readonly lastError: string | null;
}

export interface JapaneseTypographyStoreMeta {
  readonly hydrated: boolean;
  readonly storageCorrupted: boolean;
  readonly lastError: string | null;
}

let hydrated = false;
let storageCorrupted = false;
let corruptedRawCache: string | null = null;
let lastError: string | null = null;
let buckets = new Map<string, ProjectBucket>();
let snapshotCache = new Map<string, JapaneseTypographyProjectSnapshot>();
let metaCache: JapaneseTypographyStoreMeta | null = null;
const listeners = new Set<() => void>();

const DEFAULT_UPDATED_AT = "2026-12-24T00:00:00.000Z";

function resolveStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) return null;
    const s = globalThis.localStorage;
    if (!s || typeof s.getItem !== "function" || typeof s.setItem !== "function") return null;
    return s;
  } catch {
    return null;
  }
}

function createEmptyBucket(): ProjectBucket {
  return {
    config: createDefaultTypographyConfig(),
    updatedAt: DEFAULT_UPDATED_AT,
    undoStack: [],
    redoStack: [],
    quarantined: null,
  };
}

function cloneBucket(b: ProjectBucket): ProjectBucket {
  return {
    config: cloneTypographyConfig(b.config),
    updatedAt: b.updatedAt,
    undoStack: b.undoStack.map((e) => ({
      config: cloneTypographyConfig(e.config),
      updatedAt: e.updatedAt,
    })),
    redoStack: b.redoStack.map((e) => ({
      config: cloneTypographyConfig(e.config),
      updatedAt: e.updatedAt,
    })),
    quarantined: b.quarantined ? { ...b.quarantined } : null,
  };
}

function cloneBucketsMap(src: Map<string, ProjectBucket>): Map<string, ProjectBucket> {
  const out = new Map<string, ProjectBucket>();
  for (const [k, v] of src.entries()) {
    out.set(k, cloneBucket(v));
  }
  return out;
}

function clearCaches() {
  snapshotCache = new Map();
  metaCache = null;
}

function emit() {
  clearCaches();
  for (const listener of listeners) {
    listener();
  }
}

function isQuarantinedMarker(v: unknown): v is QuarantinedProjectEntry {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return Object.hasOwn(o, "__quarantined") && o.__quarantined === true && Object.hasOwn(o, "raw");
}

function serializeStoragePayload(map: Map<string, ProjectBucket>): string {
  const projects: Record<string, unknown> = Object.create(null);
  for (const [projectId, bucket] of map.entries()) {
    if (isForbiddenTypographyKey(projectId)) continue;
    // Use Object.defineProperty so prototype-named keys like "toString" are cleanly stored as own data properties
    const entry = bucket.quarantined
      ? {
          __quarantined: true,
          raw: bucket.quarantined.raw,
          reason: bucket.quarantined.reason,
        }
      : {
          config: cloneTypographyConfig(bucket.config),
          updatedAt: bucket.updatedAt,
        };
    Object.defineProperty(projects, projectId, {
      value: entry,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return JSON.stringify({
    schema: JTYPO_STORAGE_SCHEMA,
    projects,
  });
}

function readRawStorageSafely(storage: Storage): { ok: true; raw: string | null } | { ok: false } {
  try {
    return { ok: true, raw: storage.getItem(JTYPO_STORAGE_KEY) };
  } catch {
    return { ok: false };
  }
}

export function hydrateJapaneseTypographyFromStorage(): void {
  const storage = resolveStorage();
  if (!storage) {
    return;
  }
  hydrated = true;

  const readRes = readRawStorageSafely(storage);
  if (!readRes.ok) {
    storageCorrupted = true;
    corruptedRawCache = null;
    lastError = "保存領域の読み取りに失敗しました。既存データを保護して初期表示で続行します。";
    clearCaches();
    return;
  }
  if (readRes.raw === null || readRes.raw.trim() === "") {
    storageCorrupted = false;
    corruptedRawCache = null;
    clearCaches();
    return;
  }

  const scanRes = scanStrictJsonText(readRes.raw, {
    maxBytes: JTYPO_MAX_STORAGE_BYTES,
    maxNodes: JTYPO_MAX_STORAGE_NODES,
    maxDepth: JTYPO_MAX_STORAGE_DEPTH,
    rejectQuarantined: false,
  });
  if (!scanRes.ok) {
    storageCorrupted = true;
    corruptedRawCache = readRes.raw;
    buckets = new Map();
    lastError = `保存データが破損しているため保護モードで起動しました（${scanRes.error}）。`;
    clearCaches();
    return;
  }

  const root = scanRes.value;
  if (
    root.schema !== JTYPO_STORAGE_SCHEMA ||
    !root.projects ||
    typeof root.projects !== "object" ||
    Array.isArray(root.projects)
  ) {
    storageCorrupted = true;
    corruptedRawCache = readRes.raw;
    buckets = new Map();
    lastError =
      "保存データのトップレベル形式が不正なため、元データを保持したまま初期表示で起動しました。";
    clearCaches();
    return;
  }

  const nextBuckets = new Map<string, ProjectBucket>();
  const projectsObj = root.projects as Record<string, unknown>;
  for (const key of Object.keys(projectsObj)) {
    if (isForbiddenTypographyKey(key)) continue;
    const rawEntry = Object.hasOwn(projectsObj, key) ? projectsObj[key] : undefined;
    if (isQuarantinedMarker(rawEntry)) {
      const bucket = createEmptyBucket();
      bucket.quarantined = {
        __quarantined: true,
        raw: rawEntry.raw,
        reason:
          typeof rawEntry.reason === "string" ? rawEntry.reason : "保存データが破損しています。",
      };
      nextBuckets.set(key, bucket);
      continue;
    }
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      const bucket = createEmptyBucket();
      bucket.quarantined = {
        __quarantined: true,
        raw: rawEntry,
        reason: "作品データの構造が不正なため隔離しました。",
      };
      nextBuckets.set(key, bucket);
      continue;
    }
    const entryObj = rawEntry as Record<string, unknown>;
    const cfgRes = validateTypographyConfig(entryObj.config);
    if (!cfgRes.ok) {
      const bucket = createEmptyBucket();
      bucket.quarantined = {
        __quarantined: true,
        raw: rawEntry,
        reason: `作品データが不正なため隔離しました（${cfgRes.error}）。`,
      };
      nextBuckets.set(key, bucket);
      continue;
    }
    const updatedAt =
      typeof entryObj.updatedAt === "string" && entryObj.updatedAt.trim().length > 0
        ? entryObj.updatedAt
        : DEFAULT_UPDATED_AT;
    nextBuckets.set(key, {
      config: cfgRes.value,
      updatedAt,
      undoStack: [],
      redoStack: [],
      quarantined: null,
    });
  }

  buckets = nextBuckets;
  storageCorrupted = false;
  corruptedRawCache = null;
  lastError = null;
  clearCaches();
}

export function resetJapaneseTypographyStoreForTest(): void {
  hydrated = false;
  storageCorrupted = false;
  corruptedRawCache = null;
  lastError = null;
  buckets = new Map();
  clearCaches();
  listeners.clear();
}

function safeProjectKey(rawProjectId?: string | null): string {
  const normalized = normalizeTypographyProjectId(rawProjectId);
  return isForbiddenTypographyKey(normalized) ? JTYPO_DEFAULT_PROJECT_ID : normalized;
}

function persistWithThreePointRollback(
  prevBuckets: Map<string, ProjectBucket>,
  nextBuckets: Map<string, ProjectBucket>,
): ValidationResult<true> {
  const storage = resolveStorage();
  if (!storage) {
    buckets = nextBuckets;
    lastError = null;
    emit();
    return { ok: true, value: true };
  }

  // Never overwrite or remove corrupted top-level raw storage
  if (storageCorrupted) {
    const msg = "保存領域が保護モード（破損検知）のため書き込みを停止しています。";
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }

  const readBefore = readRawStorageSafely(storage);
  const prevReadOk = readBefore.ok;
  const prevRaw = readBefore.ok ? readBefore.raw : null;

  if (!prevReadOk) {
    const msg = "保存領域の状態確認に失敗したため、既存データを保護して書き込みを中止しました。";
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }

  const serialized = serializeStoragePayload(nextBuckets);
  const sizeCheck = scanStrictJsonText(serialized, {
    maxBytes: JTYPO_MAX_STORAGE_BYTES,
    maxNodes: JTYPO_MAX_STORAGE_NODES,
    maxDepth: JTYPO_MAX_STORAGE_DEPTH,
    rejectQuarantined: false,
  });
  if (!sizeCheck.ok) {
    const msg = `保存上限を超えたため保存を中止しました（${sizeCheck.error}）。`;
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }

  try {
    storage.setItem(JTYPO_STORAGE_KEY, serialized);
    const readback = storage.getItem(JTYPO_STORAGE_KEY);
    if (readback !== serialized) {
      throw new Error("readback_mismatch");
    }
  } catch {
    // 3-point rollback: memory + history + storage (only restore if prevReadOk === true)
    buckets = prevBuckets;
    if (prevReadOk) {
      try {
        if (prevRaw === null) {
          if (typeof storage.removeItem === "function") {
            storage.removeItem(JTYPO_STORAGE_KEY);
          }
        } else {
          storage.setItem(JTYPO_STORAGE_KEY, prevRaw);
        }
      } catch {
        // Keep rollback error surfaced
      }
    }
    const msg = "保存領域への書き込みまたは検証に失敗したため、変更前の状態へ巻き戻しました。";
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }

  buckets = nextBuckets;
  lastError = null;
  emit();
  return { ok: true, value: true };
}

function ensureHydrated(): void {
  if (!hydrated) {
    hydrateJapaneseTypographyFromStorage();
  }
}

export function getJapaneseTypographyProjectSnapshot(
  rawProjectId?: string | null,
): JapaneseTypographyProjectSnapshot {
  ensureHydrated();
  const projectId = safeProjectKey(rawProjectId);
  const cached = snapshotCache.get(projectId);
  if (cached) return cached;

  const bucket = buckets.get(projectId);
  const snap: JapaneseTypographyProjectSnapshot = {
    projectId,
    config: bucket ? cloneTypographyConfig(bucket.config) : createDefaultTypographyConfig(),
    updatedAt: bucket ? bucket.updatedAt : DEFAULT_UPDATED_AT,
    undoCount: bucket ? bucket.undoStack.length : 0,
    redoCount: bucket ? bucket.redoStack.length : 0,
    quarantined: Boolean(bucket?.quarantined),
    quarantineReason: bucket?.quarantined?.reason ?? null,
    storageCorrupted,
    lastError,
  };
  snapshotCache.set(projectId, snap);
  return snap;
}

export function getJapaneseTypographyStoreMeta(): JapaneseTypographyStoreMeta {
  ensureHydrated();
  if (metaCache) return metaCache;
  metaCache = {
    hydrated,
    storageCorrupted,
    lastError,
  };
  return metaCache;
}

export function subscribeJapaneseTypographyStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useJapaneseTypographyProject(
  projectId?: string | null,
): JapaneseTypographyProjectSnapshot {
  const key = safeProjectKey(projectId);
  return useSyncExternalStore(
    subscribeJapaneseTypographyStore,
    () => getJapaneseTypographyProjectSnapshot(key),
    () => getJapaneseTypographyProjectSnapshot(key),
  );
}

export function useJapaneseTypographyStoreMeta(): JapaneseTypographyStoreMeta {
  return useSyncExternalStore(
    subscribeJapaneseTypographyStore,
    getJapaneseTypographyStoreMeta,
    getJapaneseTypographyStoreMeta,
  );
}

function commitMutation(
  rawProjectId: string | null | undefined,
  nextConfig: JapaneseTypographyConfig,
  options?: { readonly pushUndo?: boolean; readonly allowClearQuarantine?: boolean },
): ValidationResult<true> {
  ensureHydrated();
  const projectId = safeProjectKey(rawProjectId);
  if (storageCorrupted) {
    const msg =
      corruptedRawCache !== null
        ? "保存データが破損しているため保護モード中です。元データを保護し書き込みを停止しています。"
        : "保存領域が読み取れないため書き込みを停止しています。";
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }

  const validRes = validateTypographyConfig(nextConfig);
  if (!validRes.ok) {
    lastError = validRes.error;
    emit();
    return validRes;
  }

  const prevBuckets = cloneBucketsMap(buckets);
  const existing = prevBuckets.get(projectId) ?? createEmptyBucket();

  if (existing.quarantined && !options?.allowClearQuarantine) {
    const msg =
      "この作品の保存データは破損により隔離中です。明示的な「隔離を解除」を実行してください。";
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }

  if (!existing.quarantined && areTypographyConfigsEqual(existing.config, validRes.value)) {
    lastError = null;
    emit();
    return { ok: true, value: true };
  }

  const nextBuckets = cloneBucketsMap(prevBuckets);
  const nextBucket = cloneBucket(existing);
  const nowIso = new Date().toISOString();

  if (options?.pushUndo !== false && !existing.quarantined) {
    nextBucket.undoStack.push({
      config: cloneTypographyConfig(existing.config),
      updatedAt: existing.updatedAt,
    });
    if (nextBucket.undoStack.length > JTYPO_UNDO_LIMIT) {
      nextBucket.undoStack.splice(0, nextBucket.undoStack.length - JTYPO_UNDO_LIMIT);
    }
    nextBucket.redoStack = [];
  }
  if (options?.allowClearQuarantine) {
    nextBucket.quarantined = null;
    nextBucket.undoStack = [];
    nextBucket.redoStack = [];
  }
  nextBucket.config = validRes.value;
  nextBucket.updatedAt = nowIso;
  nextBuckets.set(projectId, nextBucket);

  return persistWithThreePointRollback(prevBuckets, nextBuckets);
}

export const japaneseTypographyActions = {
  updateConfig(
    projectId: string | null | undefined,
    nextConfig: JapaneseTypographyConfig,
  ): ValidationResult<true> {
    return commitMutation(projectId, nextConfig, { pushUndo: true });
  },

  applyPreset(
    projectId: string | null | undefined,
    presetId: TypographyPresetId,
  ): ValidationResult<true> {
    return commitMutation(projectId, applyTypographyPreset(presetId), { pushUndo: true });
  },

  resetProject(projectId: string | null | undefined): ValidationResult<true> {
    return commitMutation(projectId, createDefaultTypographyConfig(), { pushUndo: true });
  },

  importPackJson(projectId: string | null | undefined, rawJson: string): ValidationResult<true> {
    const parsed = importTypographyPackJson(rawJson);
    if (!parsed.ok) {
      lastError = parsed.error;
      emit();
      return parsed;
    }
    // Always imports strictly into the currently active projectId
    return commitMutation(projectId, parsed.value, { pushUndo: true });
  },

  undo(projectId: string | null | undefined): ValidationResult<true> {
    ensureHydrated();
    const key = safeProjectKey(projectId);
    const prevBuckets = cloneBucketsMap(buckets);
    const existing = prevBuckets.get(key);
    if (!existing || existing.quarantined || existing.undoStack.length === 0) {
      return { ok: true, value: true };
    }
    const nextBuckets = cloneBucketsMap(prevBuckets);
    const nextBucket = cloneBucket(existing);
    const popped = nextBucket.undoStack.pop() as TypographyHistoryEntry;
    nextBucket.redoStack.push({
      config: cloneTypographyConfig(nextBucket.config),
      updatedAt: nextBucket.updatedAt,
    });
    if (nextBucket.redoStack.length > JTYPO_UNDO_LIMIT) {
      nextBucket.redoStack.splice(0, nextBucket.redoStack.length - JTYPO_UNDO_LIMIT);
    }
    nextBucket.config = popped.config;
    nextBucket.updatedAt = popped.updatedAt;
    nextBuckets.set(key, nextBucket);
    return persistWithThreePointRollback(prevBuckets, nextBuckets);
  },

  redo(projectId: string | null | undefined): ValidationResult<true> {
    ensureHydrated();
    const key = safeProjectKey(projectId);
    const prevBuckets = cloneBucketsMap(buckets);
    const existing = prevBuckets.get(key);
    if (!existing || existing.quarantined || existing.redoStack.length === 0) {
      return { ok: true, value: true };
    }
    const nextBuckets = cloneBucketsMap(prevBuckets);
    const nextBucket = cloneBucket(existing);
    const popped = nextBucket.redoStack.pop() as TypographyHistoryEntry;
    nextBucket.undoStack.push({
      config: cloneTypographyConfig(nextBucket.config),
      updatedAt: nextBucket.updatedAt,
    });
    if (nextBucket.undoStack.length > JTYPO_UNDO_LIMIT) {
      nextBucket.undoStack.splice(0, nextBucket.undoStack.length - JTYPO_UNDO_LIMIT);
    }
    nextBucket.config = popped.config;
    nextBucket.updatedAt = popped.updatedAt;
    nextBuckets.set(key, nextBucket);
    return persistWithThreePointRollback(prevBuckets, nextBuckets);
  },

  clearProjectQuarantine(projectId: string | null | undefined): ValidationResult<true> {
    return commitMutation(projectId, createDefaultTypographyConfig(), {
      pushUndo: false,
      allowClearQuarantine: true,
    });
  },

  clearError(): void {
    if (lastError !== null) {
      lastError = null;
      emit();
    }
  },
};
