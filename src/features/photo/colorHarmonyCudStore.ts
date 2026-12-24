import { useSyncExternalStore } from "react";
import {
  applyChcPreset,
  areChcConfigsEqual,
  CHC_MAX_STORAGE_BYTES,
  CHC_MAX_STORAGE_DEPTH,
  CHC_MAX_STORAGE_NODES,
  CHC_STORAGE_SCHEMA,
  CHC_UNDO_LIMIT,
  type ColorHarmonyConfig,
  type ColorHarmonyPresetId,
  cloneChcConfig,
  createDefaultChcConfig,
  importChcPackJson,
  isForbiddenChcKey,
  normalizeChcScopeParts,
  scanStrictChcJson,
  type ValidationResult,
  validateChcConfig,
} from "./colorHarmonyCudEngine";

export const CHC_STORAGE_KEY = "shitateya.colorHarmonyCud.v1";

interface QuarantinedScopeEntry {
  readonly __quarantined: true;
  readonly raw: unknown;
  readonly reason: string;
}

interface ChcHistoryEntry {
  readonly config: ColorHarmonyConfig;
  readonly updatedAt: string;
}

interface ScopeBucket {
  config: ColorHarmonyConfig;
  updatedAt: string;
  undoStack: ChcHistoryEntry[];
  redoStack: ChcHistoryEntry[];
  quarantined: QuarantinedScopeEntry | null;
}

export interface ColorHarmonyScopeSnapshot {
  readonly projectId: string;
  readonly layerName: string;
  readonly scopeKey: string;
  readonly config: ColorHarmonyConfig;
  readonly updatedAt: string;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly quarantineReason: string | null;
  readonly storageCorrupted: boolean;
  readonly lastError: string | null;
  readonly lastErrorScopeKey: string | null;
}

const DEFAULT_UPDATED_AT = "2026-12-24T00:00:00.000Z";
const ALLOWED_TOP_KEYS = new Set(["schema", "version", "entries"]);
const ALLOWED_NORMAL_ENTRY_KEYS = new Set(["scopeKey", "config", "updatedAt"]);
const ALLOWED_QUARANTINED_ENTRY_KEYS = new Set(["scopeKey", "__quarantined", "raw", "reason"]);

const utf8Encoder = new TextEncoder();

let hydrated = false;
let storageCorrupted = false;
let corruptedRawCache: string | null = null;
let lastError: string | null = null;
let lastErrorScopeKey: string | null = null;
let buckets = new Map<string, ScopeBucket>();
let snapshotCache = new Map<string, ColorHarmonyScopeSnapshot>();
const listeners = new Set<() => void>();

function resolveStorage(): Storage | null {
  try {
    // Use `in` operator so prototype-inherited localStorage on globalThis is detected properly
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) return null;
    const s = globalThis.localStorage;
    if (!s || typeof s.getItem !== "function" || typeof s.setItem !== "function") return null;
    return s;
  } catch {
    return null;
  }
}

function nowIso(): string {
  try {
    return new Date().toISOString();
  } catch {
    return DEFAULT_UPDATED_AT;
  }
}

function cloneBucket(b: ScopeBucket): ScopeBucket {
  return {
    config: cloneChcConfig(b.config),
    updatedAt: b.updatedAt,
    undoStack: b.undoStack.map((h) => ({
      config: cloneChcConfig(h.config),
      updatedAt: h.updatedAt,
    })),
    redoStack: b.redoStack.map((h) => ({
      config: cloneChcConfig(h.config),
      updatedAt: h.updatedAt,
    })),
    quarantined: b.quarantined ? { ...b.quarantined } : null,
  };
}

function cloneBucketsMap(src: Map<string, ScopeBucket>): Map<string, ScopeBucket> {
  const next = new Map<string, ScopeBucket>();
  for (const [k, v] of src.entries()) {
    next.set(k, cloneBucket(v));
  }
  return next;
}

function createEmptyBucket(): ScopeBucket {
  return {
    config: createDefaultChcConfig(),
    updatedAt: DEFAULT_UPDATED_AT,
    undoStack: [],
    redoStack: [],
    quarantined: null,
  };
}

function emit(): void {
  snapshotCache = new Map();
  for (const listener of listeners) {
    listener();
  }
}

function serializeStoragePayload(target: Map<string, ScopeBucket>): string {
  // Serialize as an entry array so even prototype-polluting scopeKey names round-trip safely
  const entries: unknown[] = [];
  for (const [scopeKey, bucket] of target.entries()) {
    if (bucket.quarantined) {
      entries.push({
        scopeKey,
        __quarantined: true,
        raw: bucket.quarantined.raw,
        reason: bucket.quarantined.reason,
      });
    } else {
      entries.push({
        scopeKey,
        config: cloneChcConfig(bucket.config),
        updatedAt: bucket.updatedAt,
      });
    }
  }
  return JSON.stringify({
    schema: CHC_STORAGE_SCHEMA,
    version: 1,
    entries,
  });
}

function hasOnlyAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key of Object.keys(obj)) {
    if (isForbiddenChcKey(key) || !allowed.has(key)) {
      return false;
    }
  }
  return true;
}

function hydrateFromStorageInternal(): void {
  const storage = resolveStorage();
  const nextBuckets = new Map<string, ScopeBucket>();
  storageCorrupted = false;
  corruptedRawCache = null;
  lastError = null;
  lastErrorScopeKey = null;

  if (!storage) {
    buckets = nextBuckets;
    hydrated = true;
    return;
  }

  let raw: string | null = null;
  try {
    raw = storage.getItem(CHC_STORAGE_KEY);
  } catch {
    storageCorrupted = true;
    corruptedRawCache = null;
    lastError = "保存領域の読み取りに失敗したため保護モードで起動しました。";
    buckets = nextBuckets;
    hydrated = true;
    return;
  }

  if (raw === null || raw === "") {
    buckets = nextBuckets;
    hydrated = true;
    return;
  }

  const scanRes = scanStrictChcJson(raw, {
    maxBytes: CHC_MAX_STORAGE_BYTES,
    maxNodes: CHC_MAX_STORAGE_NODES,
    maxDepth: CHC_MAX_STORAGE_DEPTH,
    allowQuarantinedKey: true,
  });
  if (!scanRes.ok) {
    storageCorrupted = true;
    corruptedRawCache = raw;
    lastError = `保存データが破損しています（${scanRes.error}）。保護モードで通常書込を停止しています。`;
    buckets = nextBuckets;
    hydrated = true;
    return;
  }

  const root = scanRes.value;
  if (root === null || typeof root !== "object" || Array.isArray(root)) {
    storageCorrupted = true;
    corruptedRawCache = raw;
    lastError = "保存データのトップレベル形式が不正なため保護モードで起動しました。";
    buckets = nextBuckets;
    hydrated = true;
    return;
  }

  const rootObj = root as Record<string, unknown>;
  if (
    !hasOnlyAllowedKeys(rootObj, ALLOWED_TOP_KEYS) ||
    rootObj.schema !== CHC_STORAGE_SCHEMA ||
    rootObj.version !== 1 ||
    !Array.isArray(rootObj.entries)
  ) {
    storageCorrupted = true;
    corruptedRawCache = raw;
    lastError = "未知の保存形式またはスキーマ不一致を検出したため保護モードで起動しました。";
    buckets = nextBuckets;
    hydrated = true;
    return;
  }

  const seenScopes = new Set<string>();
  for (const item of rootObj.entries) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      storageCorrupted = true;
      corruptedRawCache = raw;
      lastError = "保存エントリの構造が不正なため保護モードで起動しました。";
      buckets = new Map();
      hydrated = true;
      return;
    }
    const entry = item as Record<string, unknown>;
    if (
      !Object.hasOwn(entry, "scopeKey") ||
      typeof entry.scopeKey !== "string" ||
      entry.scopeKey.length === 0
    ) {
      storageCorrupted = true;
      corruptedRawCache = raw;
      lastError = "保存エントリのスコープ識別子が不正なため保護モードで起動しました。";
      buckets = new Map();
      hydrated = true;
      return;
    }
    const scopeKey = entry.scopeKey;
    if (seenScopes.has(scopeKey)) {
      storageCorrupted = true;
      corruptedRawCache = raw;
      lastError = "重複したスコープ識別子を検出したため保護モードで起動しました。";
      buckets = new Map();
      hydrated = true;
      return;
    }
    seenScopes.add(scopeKey);

    const hasQuarantinedFlag = Object.hasOwn(entry, "__quarantined");
    if (hasQuarantinedFlag) {
      // Strictly separate quarantined entry schema from normal entry schema
      if (
        !hasOnlyAllowedKeys(entry, ALLOWED_QUARANTINED_ENTRY_KEYS) ||
        entry.__quarantined !== true ||
        !Object.hasOwn(entry, "raw") ||
        typeof entry.reason !== "string" ||
        entry.reason.length === 0
      ) {
        const b = createEmptyBucket();
        b.quarantined = {
          __quarantined: true,
          raw: entry,
          reason: "隔離エントリ形式が不正なため安全に隔離しました。",
        };
        nextBuckets.set(scopeKey, b);
        continue;
      }
      const b = createEmptyBucket();
      b.quarantined = {
        __quarantined: true,
        raw: entry.raw,
        reason: entry.reason,
      };
      nextBuckets.set(scopeKey, b);
      continue;
    }

    if (!hasOnlyAllowedKeys(entry, ALLOWED_NORMAL_ENTRY_KEYS)) {
      const b = createEmptyBucket();
      b.quarantined = {
        __quarantined: true,
        raw: entry,
        reason: "通常エントリに未知キーまたは隔離キーが混在しているため隔離しました。",
      };
      nextBuckets.set(scopeKey, b);
      continue;
    }

    const cfgRes = validateChcConfig(entry.config);
    if (!cfgRes.ok) {
      const b = createEmptyBucket();
      b.quarantined = {
        __quarantined: true,
        raw: entry.config,
        reason: `設定値が不正なため隔離しました（${cfgRes.error}）`,
      };
      nextBuckets.set(scopeKey, b);
      continue;
    }

    const updatedAt =
      typeof entry.updatedAt === "string" && entry.updatedAt.length > 0
        ? entry.updatedAt
        : DEFAULT_UPDATED_AT;
    nextBuckets.set(scopeKey, {
      config: cfgRes.value,
      updatedAt,
      undoStack: [],
      redoStack: [],
      quarantined: null,
    });
  }

  buckets = nextBuckets;
  hydrated = true;
}

function ensureHydrated(): void {
  if (!hydrated) {
    hydrateFromStorageInternal();
  }
}

function persistWithThreePointRollback(
  prevBuckets: Map<string, ScopeBucket>,
  prevLastError: string | null,
  prevLastErrorScopeKey: string | null,
  nextBuckets: Map<string, ScopeBucket>,
  clearTransientErrorOnSuccess: boolean,
): ValidationResult<true> {
  const serialized = serializeStoragePayload(nextBuckets);
  const byteLen = utf8Encoder.encode(serialized).byteLength;
  if (byteLen > CHC_MAX_STORAGE_BYTES) {
    // Full 3-point rollback: memory + history + lastError restored unconditionally
    buckets = prevBuckets;
    lastError = prevLastError;
    lastErrorScopeKey = prevLastErrorScopeKey;
    return {
      ok: false,
      error: `保存データ合算サイズが上限（${CHC_MAX_STORAGE_BYTES.toLocaleString("ja-JP")} B）を超えるため保存を取り消しました。`,
    };
  }

  const scanCheck = scanStrictChcJson(serialized, {
    maxBytes: CHC_MAX_STORAGE_BYTES,
    maxNodes: CHC_MAX_STORAGE_NODES,
    maxDepth: CHC_MAX_STORAGE_DEPTH,
    allowQuarantinedKey: true,
  });
  if (!scanCheck.ok) {
    buckets = prevBuckets;
    lastError = prevLastError;
    lastErrorScopeKey = prevLastErrorScopeKey;
    return {
      ok: false,
      error: `保存データ検証に失敗したため取り消しました（${scanCheck.error}）`,
    };
  }

  const storage = resolveStorage();
  if (storage) {
    try {
      storage.setItem(CHC_STORAGE_KEY, serialized);
      const readback = storage.getItem(CHC_STORAGE_KEY);
      if (readback !== serialized) {
        throw new Error("readback_mismatch");
      }
    } catch {
      // Full 3-point rollback on storage write failure or readback mismatch
      buckets = prevBuckets;
      lastError = prevLastError;
      lastErrorScopeKey = prevLastErrorScopeKey;
      return {
        ok: false,
        error: "保存領域への書き込みに失敗したため直前の状態へ戻しました。",
      };
    }
  }

  buckets = nextBuckets;
  if (clearTransientErrorOnSuccess && !storageCorrupted) {
    lastError = null;
    lastErrorScopeKey = null;
  }
  emit();
  return { ok: true, value: true };
}

function getScopeSnapshot(
  projectId: string | null | undefined,
  layerName: string | null | undefined,
): ColorHarmonyScopeSnapshot {
  ensureHydrated();
  const norm = normalizeChcScopeParts(projectId, layerName);
  const cached = snapshotCache.get(norm.scopeKey);
  if (cached) return cached;

  const bucket = buckets.get(norm.scopeKey);
  const visibleError =
    storageCorrupted || lastErrorScopeKey === null || lastErrorScopeKey === norm.scopeKey
      ? lastError
      : null;

  const snap: ColorHarmonyScopeSnapshot = {
    projectId: norm.projectId,
    layerName: norm.layerName,
    scopeKey: norm.scopeKey,
    config: bucket ? cloneChcConfig(bucket.config) : createDefaultChcConfig(),
    updatedAt: bucket ? bucket.updatedAt : DEFAULT_UPDATED_AT,
    undoCount: bucket ? bucket.undoStack.length : 0,
    redoCount: bucket ? bucket.redoStack.length : 0,
    quarantined: Boolean(bucket?.quarantined),
    quarantineReason: bucket?.quarantined?.reason ?? null,
    storageCorrupted,
    lastError: visibleError,
    lastErrorScopeKey: visibleError ? lastErrorScopeKey : null,
  };
  snapshotCache.set(norm.scopeKey, snap);
  return snap;
}

function commitMutation(
  projectId: string | null | undefined,
  layerName: string | null | undefined,
  nextConfigCandidate: unknown,
  options?: { readonly pushUndo?: boolean; readonly allowClearQuarantine?: boolean },
): ValidationResult<true> {
  if (!hydrated) {
    ensureHydrated();
  }
  const { scopeKey } = normalizeChcScopeParts(projectId, layerName);
  if (storageCorrupted) {
    return {
      ok: false,
      error:
        "保存データが破損しているため保護モード中です。明示的な初期化まで変更を停止しています。",
    };
  }
  const validRes = validateChcConfig(nextConfigCandidate);
  if (!validRes.ok) {
    return validRes;
  }

  const prevBuckets = cloneBucketsMap(buckets);
  const prevLastError = lastError;
  const prevLastErrorScopeKey = lastErrorScopeKey;
  const existing = prevBuckets.get(scopeKey) ?? createEmptyBucket();

  if (existing.quarantined && !options?.allowClearQuarantine) {
    return {
      ok: false,
      error: "このスコープは隔離中のため通常編集できません。先に隔離を解除してください。",
    };
  }

  if (!existing.quarantined && areChcConfigsEqual(existing.config, validRes.value)) {
    return { ok: true, value: true };
  }

  const nextBuckets = cloneBucketsMap(prevBuckets);
  const nextBucket = cloneBucket(existing);
  if (options?.pushUndo !== false && !existing.quarantined) {
    nextBucket.undoStack.push({
      config: cloneChcConfig(existing.config),
      updatedAt: existing.updatedAt,
    });
    if (nextBucket.undoStack.length > CHC_UNDO_LIMIT) {
      nextBucket.undoStack.splice(0, nextBucket.undoStack.length - CHC_UNDO_LIMIT);
    }
    nextBucket.redoStack = [];
  }
  if (options?.allowClearQuarantine) {
    nextBucket.quarantined = null;
    nextBucket.undoStack = [];
    nextBucket.redoStack = [];
  }
  nextBucket.config = cloneChcConfig(validRes.value);
  nextBucket.updatedAt = nowIso();
  nextBuckets.set(scopeKey, nextBucket);

  return persistWithThreePointRollback(
    prevBuckets,
    prevLastError,
    prevLastErrorScopeKey,
    nextBuckets,
    true,
  );
}

export function subscribeColorHarmonyStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useColorHarmonyScope(
  projectId: string | null | undefined,
  layerName: string | null | undefined,
): ColorHarmonyScopeSnapshot {
  return useSyncExternalStore(
    subscribeColorHarmonyStore,
    () => getScopeSnapshot(projectId, layerName),
    () => getScopeSnapshot(projectId, layerName),
  );
}

export function hydrateColorHarmonyFromStorage(): void {
  hydrated = false;
  hydrateFromStorageInternal();
  emit();
}

export function resetColorHarmonyStoreForTest(): void {
  hydrated = false;
  storageCorrupted = false;
  corruptedRawCache = null;
  lastError = null;
  lastErrorScopeKey = null;
  buckets = new Map();
  snapshotCache = new Map();
  listeners.clear();
}

export function getColorHarmonyStoreDebugState(): {
  readonly hydrated: boolean;
  readonly storageCorrupted: boolean;
  readonly corruptedRawCache: string | null;
  readonly lastError: string | null;
  readonly bucketCount: number;
} {
  return {
    hydrated,
    storageCorrupted,
    corruptedRawCache,
    lastError,
    bucketCount: buckets.size,
  };
}

export const colorHarmonyActions = {
  getSnapshot: getScopeSnapshot,

  applyPreset(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
    presetId: ColorHarmonyPresetId,
  ): ValidationResult<true> {
    ensureHydrated();
    const snap = getScopeSnapshot(projectId, layerName);
    return commitMutation(projectId, layerName, applyChcPreset(presetId, snap.config.visionMode));
  },

  updateConfig(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
    patch: Partial<ColorHarmonyConfig>,
  ): ValidationResult<true> {
    ensureHydrated();
    const snap = getScopeSnapshot(projectId, layerName);
    const merged = { ...snap.config, ...patch };
    return commitMutation(projectId, layerName, merged);
  },

  importPackJson(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
    rawJson: string,
  ): ValidationResult<true> {
    ensureHydrated();
    const parsed = importChcPackJson(rawJson);
    if (!parsed.ok) return parsed;
    return commitMutation(projectId, layerName, parsed.value);
  },

  resetScope(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
  ): ValidationResult<true> {
    ensureHydrated();
    return commitMutation(projectId, layerName, createDefaultChcConfig());
  },

  undo(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
  ): ValidationResult<true> {
    ensureHydrated();
    if (storageCorrupted) {
      return { ok: false, error: "保存データが破損しているため保護モード中です。" };
    }
    const { scopeKey } = normalizeChcScopeParts(projectId, layerName);
    const prevBuckets = cloneBucketsMap(buckets);
    const prevLastError = lastError;
    const prevLastErrorScopeKey = lastErrorScopeKey;
    const existing = prevBuckets.get(scopeKey);
    if (!existing || existing.quarantined || existing.undoStack.length === 0) {
      return { ok: true, value: true };
    }
    const nextBuckets = cloneBucketsMap(prevBuckets);
    const nextBucket = cloneBucket(existing);
    const popped = nextBucket.undoStack.pop() as ChcHistoryEntry;
    nextBucket.redoStack.push({
      config: cloneChcConfig(nextBucket.config),
      updatedAt: nextBucket.updatedAt,
    });
    if (nextBucket.redoStack.length > CHC_UNDO_LIMIT) {
      nextBucket.redoStack.splice(0, nextBucket.redoStack.length - CHC_UNDO_LIMIT);
    }
    nextBucket.config = popped.config;
    nextBucket.updatedAt = popped.updatedAt;
    nextBuckets.set(scopeKey, nextBucket);
    return persistWithThreePointRollback(
      prevBuckets,
      prevLastError,
      prevLastErrorScopeKey,
      nextBuckets,
      true,
    );
  },

  redo(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
  ): ValidationResult<true> {
    ensureHydrated();
    if (storageCorrupted) {
      return { ok: false, error: "保存データが破損しているため保護モード中です。" };
    }
    const { scopeKey } = normalizeChcScopeParts(projectId, layerName);
    const prevBuckets = cloneBucketsMap(buckets);
    const prevLastError = lastError;
    const prevLastErrorScopeKey = lastErrorScopeKey;
    const existing = prevBuckets.get(scopeKey);
    if (!existing || existing.quarantined || existing.redoStack.length === 0) {
      return { ok: true, value: true };
    }
    const nextBuckets = cloneBucketsMap(prevBuckets);
    const nextBucket = cloneBucket(existing);
    const popped = nextBucket.redoStack.pop() as ChcHistoryEntry;
    nextBucket.undoStack.push({
      config: cloneChcConfig(nextBucket.config),
      updatedAt: nextBucket.updatedAt,
    });
    if (nextBucket.undoStack.length > CHC_UNDO_LIMIT) {
      nextBucket.undoStack.splice(0, nextBucket.undoStack.length - CHC_UNDO_LIMIT);
    }
    nextBucket.config = popped.config;
    nextBucket.updatedAt = popped.updatedAt;
    nextBuckets.set(scopeKey, nextBucket);
    return persistWithThreePointRollback(
      prevBuckets,
      prevLastError,
      prevLastErrorScopeKey,
      nextBuckets,
      true,
    );
  },

  clearScopeQuarantine(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
  ): ValidationResult<true> {
    ensureHydrated();
    return commitMutation(projectId, layerName, createDefaultChcConfig(), {
      pushUndo: false,
      allowClearQuarantine: true,
    });
  },

  /** Explicitly reset corrupted top-level storage with full 3-point rollback including prevRawCache. */
  clearTopLevelCorruption(): ValidationResult<true> {
    ensureHydrated();
    const prevBuckets = cloneBucketsMap(buckets);
    const prevCorrupted = storageCorrupted;
    const prevRawCache = corruptedRawCache;
    const prevLastError = lastError;
    const prevLastErrorScopeKey = lastErrorScopeKey;

    const storage = resolveStorage();
    const nextBuckets = new Map<string, ScopeBucket>();
    const serialized = serializeStoragePayload(nextBuckets);

    if (storage) {
      try {
        storage.setItem(CHC_STORAGE_KEY, serialized);
        const readback = storage.getItem(CHC_STORAGE_KEY);
        if (readback !== serialized) {
          throw new Error("readback_mismatch");
        }
      } catch {
        buckets = prevBuckets;
        storageCorrupted = prevCorrupted;
        corruptedRawCache = prevRawCache;
        lastError = prevLastError;
        lastErrorScopeKey = prevLastErrorScopeKey;
        emit();
        return {
          ok: false,
          error:
            "破損データの初期化に失敗したため、保護モードのまま直前状態へロールバックしました。",
        };
      }
    }

    buckets = nextBuckets;
    storageCorrupted = false;
    corruptedRawCache = null;
    lastError = null;
    lastErrorScopeKey = null;
    emit();
    return { ok: true, value: true };
  },

  /** Clear only transient (non-corruption) error state. */
  clearTransientError(): void {
    if (!storageCorrupted && lastError !== null) {
      lastError = null;
      lastErrorScopeKey = null;
      emit();
    }
  },
};
