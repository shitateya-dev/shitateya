import { useSyncExternalStore } from "react";
import {
  applyVboPreset,
  areVboConfigsEqual,
  cloneVboConfig,
  createDefaultVboConfig,
  importVboPackJson,
  isForbiddenVboKey,
  normalizeVboScopeParts,
  scanStrictVboJson,
  type ValidationResult,
  VBO_MAX_STORAGE_BYTES,
  VBO_MAX_STORAGE_DEPTH,
  VBO_MAX_STORAGE_NODES,
  VBO_STORAGE_SCHEMA,
  VBO_UNDO_LIMIT,
  type VectorBooleanOffsetConfig,
  type VectorBooleanPresetId,
  validateVboConfig,
} from "./vectorBooleanOffsetEngine";

export const VBO_STORAGE_KEY = "shitateya.vectorBooleanOffset.v1";

interface QuarantinedScopeEntry {
  readonly __quarantined: true;
  readonly raw: unknown;
  readonly reason: string;
}

interface VboHistoryEntry {
  readonly config: VectorBooleanOffsetConfig;
  readonly updatedAt: string;
}

interface ScopeBucket {
  config: VectorBooleanOffsetConfig;
  updatedAt: string;
  undoStack: VboHistoryEntry[];
  redoStack: VboHistoryEntry[];
  quarantined: QuarantinedScopeEntry | null;
}

export interface VectorBooleanScopeSnapshot {
  readonly projectId: string;
  readonly layerName: string;
  readonly scopeKey: string;
  readonly config: VectorBooleanOffsetConfig;
  readonly updatedAt: string;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly quarantineReason: string | null;
  readonly storageCorrupted: boolean;
  readonly lastError: string | null;
}

export interface VectorBooleanStoreMeta {
  readonly hydrated: boolean;
  readonly storageCorrupted: boolean;
  readonly lastError: string | null;
}

let hydrated = false;
let storageCorrupted = false;
let corruptedRawCache: string | null = null;
let lastError: string | null = null;
let buckets = new Map<string, ScopeBucket>();
let snapshotCache = new Map<string, VectorBooleanScopeSnapshot>();
let metaCache: VectorBooleanStoreMeta | null = null;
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

function createEmptyBucket(): ScopeBucket {
  return {
    config: createDefaultVboConfig(),
    updatedAt: DEFAULT_UPDATED_AT,
    undoStack: [],
    redoStack: [],
    quarantined: null,
  };
}

function cloneBucket(b: ScopeBucket): ScopeBucket {
  return {
    config: cloneVboConfig(b.config),
    updatedAt: b.updatedAt,
    undoStack: b.undoStack.map((e) => ({
      config: cloneVboConfig(e.config),
      updatedAt: e.updatedAt,
    })),
    redoStack: b.redoStack.map((e) => ({
      config: cloneVboConfig(e.config),
      updatedAt: e.updatedAt,
    })),
    quarantined: b.quarantined ? { ...b.quarantined } : null,
  };
}

function cloneBucketsMap(src: Map<string, ScopeBucket>): Map<string, ScopeBucket> {
  const out = new Map<string, ScopeBucket>();
  for (const [k, v] of src.entries()) {
    out.set(k, cloneBucket(v));
  }
  return out;
}

function clearCaches(): void {
  snapshotCache = new Map();
  metaCache = null;
}

function emit(): void {
  clearCaches();
  for (const listener of listeners) {
    listener();
  }
}

function isQuarantinedMarker(v: unknown): v is QuarantinedScopeEntry {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return Object.hasOwn(o, "__quarantined") && o.__quarantined === true && Object.hasOwn(o, "raw");
}

function serializeStoragePayload(map: Map<string, ScopeBucket>): string {
  const scopes: Record<string, unknown> = Object.create(null);
  for (const [scopeKey, bucket] of map.entries()) {
    if (isForbiddenVboKey(scopeKey)) continue;
    const entry = bucket.quarantined
      ? {
          __quarantined: true,
          raw: bucket.quarantined.raw,
          reason: bucket.quarantined.reason,
        }
      : {
          config: cloneVboConfig(bucket.config),
          updatedAt: bucket.updatedAt,
        };
    Object.defineProperty(scopes, scopeKey, {
      value: entry,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return JSON.stringify({
    schema: VBO_STORAGE_SCHEMA,
    scopes,
  });
}

function readRawStorageSafely(storage: Storage): { ok: true; raw: string | null } | { ok: false } {
  try {
    return { ok: true, raw: storage.getItem(VBO_STORAGE_KEY) };
  } catch {
    return { ok: false };
  }
}

export function hydrateVectorBooleanFromStorage(): void {
  const storage = resolveStorage();
  if (!storage) return;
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

  const scanRes = scanStrictVboJson(readRes.raw, {
    maxBytes: VBO_MAX_STORAGE_BYTES,
    maxNodes: VBO_MAX_STORAGE_NODES,
    maxDepth: VBO_MAX_STORAGE_DEPTH,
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
    root.schema !== VBO_STORAGE_SCHEMA ||
    !root.scopes ||
    typeof root.scopes !== "object" ||
    Array.isArray(root.scopes)
  ) {
    storageCorrupted = true;
    corruptedRawCache = readRes.raw;
    buckets = new Map();
    lastError =
      "保存データのトップレベル形式が不正なため、元データを保持したまま初期表示で起動しました。";
    clearCaches();
    return;
  }

  const nextBuckets = new Map<string, ScopeBucket>();
  const scopesObj = root.scopes as Record<string, unknown>;
  for (const key of Object.keys(scopesObj)) {
    if (isForbiddenVboKey(key)) continue;
    const rawEntry = Object.hasOwn(scopesObj, key) ? scopesObj[key] : undefined;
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
        reason: "スコープデータの構造が不正なため隔離しました。",
      };
      nextBuckets.set(key, bucket);
      continue;
    }
    const entryObj = rawEntry as Record<string, unknown>;
    const cfgRes = validateVboConfig(entryObj.config);
    if (!cfgRes.ok) {
      const bucket = createEmptyBucket();
      bucket.quarantined = {
        __quarantined: true,
        raw: rawEntry,
        reason: `スコープデータが不正なため隔離しました（${cfgRes.error}）。`,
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

export function resetVectorBooleanStoreForTest(): void {
  hydrated = false;
  storageCorrupted = false;
  corruptedRawCache = null;
  lastError = null;
  buckets = new Map();
  clearCaches();
  listeners.clear();
}

function ensureHydrated(): void {
  if (!hydrated) {
    hydrateVectorBooleanFromStorage();
  }
}

function persistWithThreePointRollback(
  prevBuckets: Map<string, ScopeBucket>,
  nextBuckets: Map<string, ScopeBucket>,
): ValidationResult<true> {
  const storage = resolveStorage();
  if (!storage) {
    buckets = nextBuckets;
    lastError = null;
    emit();
    return { ok: true, value: true };
  }

  if (storageCorrupted) {
    const msg = "保存領域が保護モード（破損検知）のため書き込みを停止しています。";
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }

  const readBefore = readRawStorageSafely(storage);
  if (!readBefore.ok) {
    const msg = "保存領域の状態確認に失敗したため、既存データを保護して書き込みを中止しました。";
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }
  const prevRaw = readBefore.raw;

  const serialized = serializeStoragePayload(nextBuckets);
  const sizeCheck = scanStrictVboJson(serialized, {
    maxBytes: VBO_MAX_STORAGE_BYTES,
    maxNodes: VBO_MAX_STORAGE_NODES,
    maxDepth: VBO_MAX_STORAGE_DEPTH,
    rejectQuarantined: false,
  });
  if (!sizeCheck.ok) {
    const msg = `保存上限を超えたため保存を中止しました（${sizeCheck.error}）。`;
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }

  try {
    storage.setItem(VBO_STORAGE_KEY, serialized);
    const readback = storage.getItem(VBO_STORAGE_KEY);
    if (readback !== serialized) {
      throw new Error("readback_mismatch");
    }
  } catch {
    buckets = prevBuckets;
    try {
      if (prevRaw === null) {
        if (typeof storage.removeItem === "function") {
          storage.removeItem(VBO_STORAGE_KEY);
        }
      } else {
        storage.setItem(VBO_STORAGE_KEY, prevRaw);
      }
    } catch {
      // Keep rollback error surfaced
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

export function getVectorBooleanScopeSnapshot(
  rawProjectId?: string | null,
  rawLayerName?: string | null,
): VectorBooleanScopeSnapshot {
  ensureHydrated();
  const { projectId, layerName, scopeKey } = normalizeVboScopeParts(rawProjectId, rawLayerName);
  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;

  const bucket = buckets.get(scopeKey);
  const snap: VectorBooleanScopeSnapshot = {
    projectId,
    layerName,
    scopeKey,
    config: bucket ? cloneVboConfig(bucket.config) : createDefaultVboConfig(),
    updatedAt: bucket ? bucket.updatedAt : DEFAULT_UPDATED_AT,
    undoCount: bucket ? bucket.undoStack.length : 0,
    redoCount: bucket ? bucket.redoStack.length : 0,
    quarantined: Boolean(bucket?.quarantined),
    quarantineReason: bucket?.quarantined?.reason ?? null,
    storageCorrupted,
    lastError,
  };
  snapshotCache.set(scopeKey, snap);
  return snap;
}

export function getVectorBooleanStoreMeta(): VectorBooleanStoreMeta {
  ensureHydrated();
  if (metaCache) return metaCache;
  metaCache = {
    hydrated,
    storageCorrupted,
    lastError,
  };
  return metaCache;
}

export function subscribeVectorBooleanStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useVectorBooleanScope(
  projectId?: string | null,
  layerName?: string | null,
): VectorBooleanScopeSnapshot {
  const { projectId: p, layerName: l } = normalizeVboScopeParts(projectId, layerName);
  return useSyncExternalStore(
    subscribeVectorBooleanStore,
    () => getVectorBooleanScopeSnapshot(p, l),
    () => getVectorBooleanScopeSnapshot(p, l),
  );
}

function commitMutation(
  rawProjectId: string | null | undefined,
  rawLayerName: string | null | undefined,
  nextConfig: VectorBooleanOffsetConfig,
  options?: { readonly pushUndo?: boolean; readonly allowClearQuarantine?: boolean },
): ValidationResult<true> {
  ensureHydrated();
  const { scopeKey } = normalizeVboScopeParts(rawProjectId, rawLayerName);
  if (storageCorrupted) {
    const msg =
      corruptedRawCache !== null
        ? "保存データが破損しているため保護モード中です。元データを保護し書き込みを停止しています。"
        : "保存領域が読み取れないため書き込みを停止しています。";
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }

  const validRes = validateVboConfig(nextConfig);
  if (!validRes.ok) {
    lastError = validRes.error;
    emit();
    return validRes;
  }

  const prevBuckets = cloneBucketsMap(buckets);
  const existing = prevBuckets.get(scopeKey) ?? createEmptyBucket();

  if (existing.quarantined && !options?.allowClearQuarantine) {
    const msg =
      "このレイヤーの保存データは破損により隔離中です。明示的な「隔離を解除」を実行してください。";
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }

  if (!existing.quarantined && areVboConfigsEqual(existing.config, validRes.value)) {
    lastError = null;
    emit();
    return { ok: true, value: true };
  }

  const nextBuckets = cloneBucketsMap(prevBuckets);
  const nextBucket = cloneBucket(existing);
  const nowIso = new Date().toISOString();

  if (options?.pushUndo !== false && !existing.quarantined) {
    nextBucket.undoStack.push({
      config: cloneVboConfig(existing.config),
      updatedAt: existing.updatedAt,
    });
    if (nextBucket.undoStack.length > VBO_UNDO_LIMIT) {
      nextBucket.undoStack.splice(0, nextBucket.undoStack.length - VBO_UNDO_LIMIT);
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
  nextBuckets.set(scopeKey, nextBucket);

  return persistWithThreePointRollback(prevBuckets, nextBuckets);
}

export const vectorBooleanActions = {
  updateConfig(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
    nextConfig: VectorBooleanOffsetConfig,
  ): ValidationResult<true> {
    return commitMutation(projectId, layerName, nextConfig, { pushUndo: true });
  },

  applyPreset(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
    presetId: VectorBooleanPresetId,
  ): ValidationResult<true> {
    return commitMutation(projectId, layerName, applyVboPreset(presetId), { pushUndo: true });
  },

  resetScope(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
  ): ValidationResult<true> {
    return commitMutation(projectId, layerName, createDefaultVboConfig(), { pushUndo: true });
  },

  importPackJson(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
    rawJson: string,
  ): ValidationResult<true> {
    ensureHydrated();
    const { scopeKey } = normalizeVboScopeParts(projectId, layerName);
    if (storageCorrupted) {
      const msg = "保存データが破損しているため保護モード中です。取り込みを停止しています。";
      lastError = msg;
      emit();
      return { ok: false, error: msg };
    }
    if (buckets.get(scopeKey)?.quarantined) {
      const msg =
        "このレイヤーは隔離中のため取り込みできません。明示的な「隔離を解除」を実行してください。";
      lastError = msg;
      emit();
      return { ok: false, error: msg };
    }
    const parsed = importVboPackJson(rawJson);
    if (!parsed.ok) {
      lastError = parsed.error;
      emit();
      return parsed;
    }
    return commitMutation(projectId, layerName, parsed.value, { pushUndo: true });
  },

  undo(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
  ): ValidationResult<true> {
    ensureHydrated();
    if (storageCorrupted) {
      const msg = "保存データが破損しているため保護モード中です。元に戻す操作を停止しています。";
      lastError = msg;
      emit();
      return { ok: false, error: msg };
    }
    const { scopeKey } = normalizeVboScopeParts(projectId, layerName);
    const prevBuckets = cloneBucketsMap(buckets);
    const existing = prevBuckets.get(scopeKey);
    if (!existing || existing.quarantined || existing.undoStack.length === 0) {
      return { ok: true, value: true };
    }
    const nextBuckets = cloneBucketsMap(prevBuckets);
    const nextBucket = cloneBucket(existing);
    const popped = nextBucket.undoStack.pop() as VboHistoryEntry;
    nextBucket.redoStack.push({
      config: cloneVboConfig(nextBucket.config),
      updatedAt: nextBucket.updatedAt,
    });
    if (nextBucket.redoStack.length > VBO_UNDO_LIMIT) {
      nextBucket.redoStack.splice(0, nextBucket.redoStack.length - VBO_UNDO_LIMIT);
    }
    nextBucket.config = popped.config;
    nextBucket.updatedAt = popped.updatedAt;
    nextBuckets.set(scopeKey, nextBucket);
    return persistWithThreePointRollback(prevBuckets, nextBuckets);
  },

  redo(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
  ): ValidationResult<true> {
    ensureHydrated();
    if (storageCorrupted) {
      const msg = "保存データが破損しているため保護モード中です。やり直し操作を停止しています。";
      lastError = msg;
      emit();
      return { ok: false, error: msg };
    }
    const { scopeKey } = normalizeVboScopeParts(projectId, layerName);
    const prevBuckets = cloneBucketsMap(buckets);
    const existing = prevBuckets.get(scopeKey);
    if (!existing || existing.quarantined || existing.redoStack.length === 0) {
      return { ok: true, value: true };
    }
    const nextBuckets = cloneBucketsMap(prevBuckets);
    const nextBucket = cloneBucket(existing);
    const popped = nextBucket.redoStack.pop() as VboHistoryEntry;
    nextBucket.undoStack.push({
      config: cloneVboConfig(nextBucket.config),
      updatedAt: nextBucket.updatedAt,
    });
    if (nextBucket.undoStack.length > VBO_UNDO_LIMIT) {
      nextBucket.undoStack.splice(0, nextBucket.undoStack.length - VBO_UNDO_LIMIT);
    }
    nextBucket.config = popped.config;
    nextBucket.updatedAt = popped.updatedAt;
    nextBuckets.set(scopeKey, nextBucket);
    return persistWithThreePointRollback(prevBuckets, nextBuckets);
  },

  clearScopeQuarantine(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
  ): ValidationResult<true> {
    return commitMutation(projectId, layerName, createDefaultVboConfig(), {
      pushUndo: false,
      allowClearQuarantine: true,
    });
  },

  /** Explicitly reset corrupted top-level storage with full 3-point rollback on failure. */
  clearTopLevelCorruption(): ValidationResult<true> {
    ensureHydrated();
    const prevBuckets = cloneBucketsMap(buckets);
    const prevCorrupted = storageCorrupted;
    const prevRawCache = corruptedRawCache;
    const prevError = lastError;

    const storage = resolveStorage();
    const nextBuckets = new Map<string, ScopeBucket>();
    const serialized = serializeStoragePayload(nextBuckets);

    if (storage) {
      try {
        storage.setItem(VBO_STORAGE_KEY, serialized);
        const readback = storage.getItem(VBO_STORAGE_KEY);
        if (readback !== serialized) {
          throw new Error("readback_mismatch");
        }
      } catch {
        // Full 3-point rollback: memory + corruption/raw flags + error message
        buckets = prevBuckets;
        storageCorrupted = prevCorrupted;
        corruptedRawCache = prevRawCache;
        lastError =
          prevError ?? "破損データの初期化に失敗したため、保護モードのままロールバックしました。";
        emit();
        return {
          ok: false,
          error: "破損データの初期化に失敗したため、保護モードのままロールバックしました。",
        };
      }
    }

    buckets = nextBuckets;
    storageCorrupted = false;
    corruptedRawCache = null;
    lastError = null;
    emit();
    return { ok: true, value: true };
  },

  clearError(): void {
    if (lastError !== null) {
      lastError = null;
      emit();
    }
  },
};
