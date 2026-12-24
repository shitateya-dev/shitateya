import { useSyncExternalStore } from "react";
import {
  arePseConfigsEqual,
  clonePseConfig,
  createDefaultPseConfig,
  createSampleConfig,
  importPsePackJson,
  isForbiddenPseScopeKey,
  isPlainObject,
  normalizeProjectScopeKey,
  PSE_MAX_STORAGE_BYTES,
  PSE_MAX_STORAGE_DEPTH,
  PSE_MAX_STORAGE_NODES,
  PSE_STORAGE_SCHEMA,
  PSE_STORAGE_VERSION,
  PSE_UNDO_LIMIT,
  type PseFlashQcConfig,
  type PseSampleId,
  type PseValidationResult,
  scanStrictJsonText,
  utf8ByteLength,
  validatePseConfig,
} from "./pseFlashQcEngine";

export const PSE_STORAGE_KEY = "shitateya.pseFlashQc.v1";

interface QuarantinedScopeEntry {
  readonly __quarantined: true;
  readonly raw: unknown;
  readonly reason: string;
}

interface PseHistoryEntry {
  readonly config: PseFlashQcConfig;
  readonly updatedAt: string;
}

interface ScopeBucket {
  config: PseFlashQcConfig;
  updatedAt: string;
  undoStack: PseHistoryEntry[];
  redoStack: PseHistoryEntry[];
  quarantined: QuarantinedScopeEntry | null;
}

export interface PseProjectSnapshot {
  readonly scopeKey: string;
  readonly config: PseFlashQcConfig;
  readonly updatedAt: string;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly quarantineReason: string | null;
  readonly storageCorrupted: boolean;
  readonly lastError: string | null;
}

const DEFAULT_UPDATED_AT = "2026-12-24T00:00:00.000Z";

let hydrated = false;
let storageCorrupted = false;
let corruptedRawCache: string | null = null;
let lastError: string | null = null;
let buckets = new Map<string, ScopeBucket>();
let snapshotCache = new Map<string, PseProjectSnapshot>();
const listeners = new Set<() => void>();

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
    config: createDefaultPseConfig(),
    updatedAt: DEFAULT_UPDATED_AT,
    undoStack: [],
    redoStack: [],
    quarantined: null,
  };
}

function cloneBucket(b: ScopeBucket): ScopeBucket {
  return {
    config: clonePseConfig(b.config),
    updatedAt: b.updatedAt,
    undoStack: b.undoStack.map((e) => ({
      config: clonePseConfig(e.config),
      updatedAt: e.updatedAt,
    })),
    redoStack: b.redoStack.map((e) => ({
      config: clonePseConfig(e.config),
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

function clearCaches() {
  snapshotCache = new Map();
}

function emit() {
  clearCaches();
  for (const listener of listeners) {
    listener();
  }
}

function readStorageRaw(storage: Storage): { ok: true; raw: string | null } | { ok: false } {
  try {
    const raw = storage.getItem(PSE_STORAGE_KEY);
    return { ok: true, raw: typeof raw === "string" ? raw : null };
  } catch {
    return { ok: false };
  }
}

function serializeBuckets(src: Map<string, ScopeBucket>): string {
  // Store scopes and quarantined entries as safe entry arrays so even prototype/Object
  // pollution keys (e.g. "__proto__", "constructor", "toString") round-trip cleanly
  // through strict JSON scanning without emitting forbidden keys or nested "__quarantined".
  const scopes: Array<{
    readonly scopeKey: string;
    readonly config: PseFlashQcConfig;
    readonly updatedAt: string;
  }> = [];
  const quarantined: Array<{
    readonly scopeKey: string;
    readonly quarantined: true;
    readonly raw: unknown;
    readonly reason: string;
  }> = [];

  for (const [scopeKey, bucket] of src.entries()) {
    if (bucket.quarantined) {
      quarantined.push({
        scopeKey,
        quarantined: true,
        raw: bucket.quarantined.raw,
        reason: bucket.quarantined.reason,
      });
    } else {
      scopes.push({
        scopeKey,
        config: clonePseConfig(bucket.config),
        updatedAt: bucket.updatedAt,
      });
    }
  }

  const root = Object.create(null) as Record<string, unknown>;
  root.schema = PSE_STORAGE_SCHEMA;
  root.version = PSE_STORAGE_VERSION;
  root.scopes = scopes;
  if (quarantined.length > 0) {
    root.__quarantined = quarantined;
  }
  return JSON.stringify(root);
}

function hydrateFromStorage() {
  if (hydrated) return;
  const storage = resolveStorage();
  if (!storage) return;

  const read = readStorageRaw(storage);
  hydrated = true;

  if (!read.ok) {
    storageCorrupted = true;
    corruptedRawCache = null;
    lastError = "保存データの読み取りに失敗したため、元データを保護して起動しました。";
    clearCaches();
    return;
  }
  if (read.raw === null) {
    storageCorrupted = false;
    corruptedRawCache = null;
    buckets = new Map();
    lastError = null;
    clearCaches();
    return;
  }

  const scanned = scanStrictJsonText(read.raw, {
    maxBytes: PSE_MAX_STORAGE_BYTES,
    maxNodes: PSE_MAX_STORAGE_NODES,
    maxDepth: PSE_MAX_STORAGE_DEPTH,
    allowTopLevelQuarantine: true,
  });

  if (!scanned.ok || !isPlainObject(scanned.value)) {
    storageCorrupted = true;
    corruptedRawCache = read.raw;
    buckets = new Map();
    lastError = scanned.ok
      ? "保存データの形式が破損しています。元データは消去せず保持しています。"
      : `保存データが破損しています（${scanned.error}）。元データは保持しています。`;
    clearCaches();
    return;
  }

  const root = scanned.value;
  const scopesIsArray = Array.isArray(root.scopes);
  if (
    root.schema !== PSE_STORAGE_SCHEMA ||
    root.version !== PSE_STORAGE_VERSION ||
    (!scopesIsArray && !isPlainObject(root.scopes))
  ) {
    storageCorrupted = true;
    corruptedRawCache = read.raw;
    buckets = new Map();
    lastError = "保存データのスキーマが不正です。元データは消去せず保持しています。";
    clearCaches();
    return;
  }

  const hasQ = Object.hasOwn(root, "__quarantined");
  if (hasQ && !Array.isArray(root.__quarantined) && !isPlainObject(root.__quarantined)) {
    storageCorrupted = true;
    corruptedRawCache = read.raw;
    buckets = new Map();
    lastError = "隔離領域の形式が破損しています。元データは保持しています。";
    clearCaches();
    return;
  }

  const nextBuckets = new Map<string, ScopeBucket>();
  const ingestScopeEntry = (key: string, rawEntry: unknown) => {
    if (!isPlainObject(rawEntry)) {
      nextBuckets.set(key, {
        ...createEmptyBucket(),
        quarantined: {
          __quarantined: true,
          raw: rawEntry,
          reason: "作品データの構造が不正なため隔離しました。",
        },
      });
      return;
    }
    const cfgRes = validatePseConfig(rawEntry.config);
    if (!cfgRes.ok) {
      nextBuckets.set(key, {
        ...createEmptyBucket(),
        quarantined: {
          __quarantined: true,
          raw: rawEntry,
          reason: cfgRes.error,
        },
      });
      return;
    }
    const updatedAt =
      typeof rawEntry.updatedAt === "string" && rawEntry.updatedAt.length <= 40
        ? rawEntry.updatedAt
        : DEFAULT_UPDATED_AT;
    nextBuckets.set(key, {
      config: cfgRes.value,
      updatedAt,
      undoStack: [],
      redoStack: [],
      quarantined: null,
    });
  };

  if (scopesIsArray) {
    for (const item of root.scopes as unknown[]) {
      if (!isPlainObject(item) || typeof item.scopeKey !== "string") {
        storageCorrupted = true;
        corruptedRawCache = read.raw;
        buckets = new Map();
        lastError = "保存データの作品エントリ形式が破損しています。元データは保持しています。";
        clearCaches();
        return;
      }
      ingestScopeEntry(item.scopeKey, item);
    }
  } else {
    const scopeObj = root.scopes as Record<string, unknown>;
    for (const key of Object.keys(scopeObj)) {
      if (isForbiddenPseScopeKey(key) && !["toString", "hasOwnProperty", "valueOf"].includes(key)) {
        continue;
      }
      ingestScopeEntry(key, scopeObj[key]);
    }
  }

  const ingestQuarantineEntry = (key: string, qEntry: unknown) => {
    const existing = nextBuckets.get(key) ?? createEmptyBucket();
    if (
      isPlainObject(qEntry) &&
      (qEntry.quarantined === true || qEntry.__quarantined === true) &&
      typeof qEntry.reason === "string"
    ) {
      existing.quarantined = {
        __quarantined: true,
        raw: Object.hasOwn(qEntry, "raw") ? qEntry.raw : null,
        reason: qEntry.reason,
      };
    } else {
      existing.quarantined = {
        __quarantined: true,
        raw: qEntry,
        reason: "破損した隔離マーカーを保持しています。",
      };
    }
    nextBuckets.set(key, existing);
  };

  if (Array.isArray(root.__quarantined)) {
    for (const item of root.__quarantined) {
      if (!isPlainObject(item) || typeof item.scopeKey !== "string") {
        storageCorrupted = true;
        corruptedRawCache = read.raw;
        buckets = new Map();
        lastError = "隔離領域のエントリ形式が破損しています。元データは保持しています。";
        clearCaches();
        return;
      }
      ingestQuarantineEntry(item.scopeKey, item);
    }
  } else if (isPlainObject(root.__quarantined)) {
    const qObj = root.__quarantined;
    for (const key of Object.keys(qObj)) {
      ingestQuarantineEntry(key, qObj[key]);
    }
  }

  buckets = nextBuckets;
  storageCorrupted = false;
  corruptedRawCache = null;
  lastError = null;
  clearCaches();
}

function persistWithThreePointRollback(
  nextBuckets: Map<string, ScopeBucket>,
  prevBuckets: Map<string, ScopeBucket>,
  prevCorrupted: boolean,
  prevCorruptedRaw: string | null,
  prevError: string | null,
): PseValidationResult<void> {
  const storage = resolveStorage();
  if (!storage) {
    // SSR / no storage: update memory only
    buckets = nextBuckets;
    storageCorrupted = false;
    corruptedRawCache = null;
    lastError = null;
    emit();
    return { ok: true, value: undefined };
  }

  const prevRead = readStorageRaw(storage);
  if (!prevRead.ok) {
    // Do NOT removeItem or overwrite when prior read failed
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    corruptedRawCache = prevCorruptedRaw;
    lastError = "保存領域を読み取れなかったため、変更を中止し元データを保持しました。";
    emit();
    return { ok: false, error: lastError };
  }

  let serialized: string;
  try {
    serialized = serializeBuckets(nextBuckets);
  } catch {
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    corruptedRawCache = prevCorruptedRaw;
    lastError = "保存データの直列化に失敗したため、変更を巻き戻しました。";
    emit();
    return { ok: false, error: lastError };
  }

  if (utf8ByteLength(serialized) > PSE_MAX_STORAGE_BYTES) {
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    corruptedRawCache = prevCorruptedRaw;
    lastError = "保存データ合計サイズが上限（4 MiB）を超えるため、変更を巻き戻しました。";
    emit();
    return { ok: false, error: lastError };
  }

  const rollbackStorage = (): boolean => {
    try {
      if (prevRead.raw !== null) {
        storage.setItem(PSE_STORAGE_KEY, prevRead.raw);
      } else if (typeof storage.removeItem === "function") {
        storage.removeItem(PSE_STORAGE_KEY);
      }
      const verify = readStorageRaw(storage);
      return verify.ok && verify.raw === prevRead.raw;
    } catch {
      return false;
    }
  };

  try {
    storage.setItem(PSE_STORAGE_KEY, serialized);
  } catch {
    const restored = rollbackStorage();
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    corruptedRawCache = prevCorruptedRaw;
    lastError = restored
      ? "保存に失敗したため、メモリ・履歴・保存領域を直前状態へ巻き戻しました。"
      : "保存および元データの復元に失敗しました。メモリと保存領域が不一致の可能性があります。";
    emit();
    return { ok: false, error: lastError };
  }

  const readBack = readStorageRaw(storage);
  if (!readBack.ok || readBack.raw !== serialized) {
    const restored = rollbackStorage();
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    corruptedRawCache = prevCorruptedRaw;
    lastError = restored
      ? "保存後の読み戻し検証に失敗したため、3 点を直前状態へ巻き戻しました。"
      : "読み戻し検証と元データの復元に失敗しました。メモリと保存領域が不一致の可能性があります。";
    emit();
    return { ok: false, error: lastError };
  }

  buckets = nextBuckets;
  storageCorrupted = false;
  corruptedRawCache = null;
  lastError = null;
  void prevError;
  emit();
  return { ok: true, value: undefined };
}

function getOrCreateBucket(map: Map<string, ScopeBucket>, scopeKey: string): ScopeBucket {
  const existing = map.get(scopeKey);
  if (existing) return existing;
  const created = createEmptyBucket();
  map.set(scopeKey, created);
  return created;
}

export function getPseProjectSnapshot(rawScopeKey?: string | null): PseProjectSnapshot {
  hydrateFromStorage();
  const scopeKey = normalizeProjectScopeKey(rawScopeKey);
  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;

  const bucket = buckets.get(scopeKey) ?? createEmptyBucket();
  const snap: PseProjectSnapshot = {
    scopeKey,
    config: clonePseConfig(bucket.config),
    updatedAt: bucket.updatedAt,
    undoCount: bucket.undoStack.length,
    redoCount: bucket.redoStack.length,
    quarantined: bucket.quarantined !== null,
    quarantineReason: bucket.quarantined?.reason ?? null,
    storageCorrupted,
    lastError,
  };
  snapshotCache.set(scopeKey, snap);
  return snap;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePseFlashQcProject(rawScopeKey?: string | null): PseProjectSnapshot {
  const scopeKey = normalizeProjectScopeKey(rawScopeKey);
  return useSyncExternalStore(
    subscribe,
    () => getPseProjectSnapshot(scopeKey),
    () => getPseProjectSnapshot(scopeKey),
  );
}

function commitMutation(
  rawScopeKey: string | null | undefined,
  nextConfigCandidate: PseFlashQcConfig,
  recordUndo = true,
): PseValidationResult<PseFlashQcConfig> {
  hydrateFromStorage();
  const scopeKey = normalizeProjectScopeKey(rawScopeKey);

  if (storageCorrupted) {
    return {
      ok: false,
      error:
        "保存領域が破損しているため通常書き込みをブロックしています。先に隔離解除を実行してください。",
    };
  }

  const prevBuckets = cloneBucketsMap(buckets);
  const prevCorrupted = storageCorrupted;
  const prevCorruptedRaw = corruptedRawCache;
  const prevError = lastError;

  const current = prevBuckets.get(scopeKey);
  if (current?.quarantined) {
    return {
      ok: false,
      error: "この作品の検査データは破損により隔離されています。先に隔離を解除してください。",
    };
  }

  const validated = validatePseConfig(nextConfigCandidate);
  if (!validated.ok) return validated;

  const currConfig = current?.config ?? createDefaultPseConfig();
  if (arePseConfigsEqual(currConfig, validated.value)) {
    return { ok: true, value: clonePseConfig(currConfig) };
  }

  const nextBuckets = cloneBucketsMap(prevBuckets);
  const bucket = getOrCreateBucket(nextBuckets, scopeKey);
  if (recordUndo) {
    bucket.undoStack.push({
      config: clonePseConfig(bucket.config),
      updatedAt: bucket.updatedAt,
    });
    if (bucket.undoStack.length > PSE_UNDO_LIMIT) {
      bucket.undoStack.splice(0, bucket.undoStack.length - PSE_UNDO_LIMIT);
    }
    bucket.redoStack = [];
  }
  bucket.config = clonePseConfig(validated.value);
  bucket.updatedAt = new Date().toISOString();

  const saved = persistWithThreePointRollback(
    nextBuckets,
    prevBuckets,
    prevCorrupted,
    prevCorruptedRaw,
    prevError,
  );
  if (!saved.ok) return saved;
  return { ok: true, value: clonePseConfig(validated.value) };
}

export const pseFlashQcActions = {
  updateConfig(
    rawScopeKey: string | null | undefined,
    updater: (prev: PseFlashQcConfig) => PseFlashQcConfig,
  ): PseValidationResult<PseFlashQcConfig> {
    hydrateFromStorage();
    const scopeKey = normalizeProjectScopeKey(rawScopeKey);
    const current = buckets.get(scopeKey)?.config ?? createDefaultPseConfig();
    return commitMutation(scopeKey, updater(clonePseConfig(current)), true);
  },

  applySample(
    rawScopeKey: string | null | undefined,
    sampleId: PseSampleId,
  ): PseValidationResult<PseFlashQcConfig> {
    hydrateFromStorage();
    const scopeKey = normalizeProjectScopeKey(rawScopeKey);
    const current = buckets.get(scopeKey)?.config ?? createDefaultPseConfig();
    return commitMutation(
      scopeKey,
      createSampleConfig(sampleId, current.profileId, current.fps),
      true,
    );
  },

  resetScope(rawScopeKey: string | null | undefined): PseValidationResult<PseFlashQcConfig> {
    hydrateFromStorage();
    return commitMutation(rawScopeKey, createDefaultPseConfig(), true);
  },

  importPack(
    rawScopeKey: string | null | undefined,
    rawJson: string,
  ): PseValidationResult<PseFlashQcConfig> {
    hydrateFromStorage();
    const parsed = importPsePackJson(rawJson);
    if (!parsed.ok) return parsed;
    return commitMutation(rawScopeKey, parsed.value, true);
  },

  undo(rawScopeKey: string | null | undefined): PseValidationResult<PseFlashQcConfig> {
    hydrateFromStorage();
    const scopeKey = normalizeProjectScopeKey(rawScopeKey);
    if (storageCorrupted) {
      return { ok: false, error: "保存領域が破損しているため元に戻せません。" };
    }
    const prevBuckets = cloneBucketsMap(buckets);
    const bucket = prevBuckets.get(scopeKey);
    if (!bucket || bucket.quarantined || bucket.undoStack.length === 0) {
      return { ok: false, error: "元に戻せる履歴がありません。" };
    }
    const nextBuckets = cloneBucketsMap(prevBuckets);
    const nextBucket = getOrCreateBucket(nextBuckets, scopeKey);
    const entry = nextBucket.undoStack.pop();
    if (!entry) return { ok: false, error: "元に戻せる履歴がありません。" };
    nextBucket.redoStack.push({
      config: clonePseConfig(nextBucket.config),
      updatedAt: nextBucket.updatedAt,
    });
    nextBucket.config = clonePseConfig(entry.config);
    nextBucket.updatedAt = entry.updatedAt;
    const saved = persistWithThreePointRollback(
      nextBuckets,
      prevBuckets,
      storageCorrupted,
      corruptedRawCache,
      lastError,
    );
    if (!saved.ok) return saved;
    return { ok: true, value: clonePseConfig(entry.config) };
  },

  redo(rawScopeKey: string | null | undefined): PseValidationResult<PseFlashQcConfig> {
    hydrateFromStorage();
    const scopeKey = normalizeProjectScopeKey(rawScopeKey);
    if (storageCorrupted) {
      return { ok: false, error: "保存領域が破損しているためやり直せません。" };
    }
    const prevBuckets = cloneBucketsMap(buckets);
    const bucket = prevBuckets.get(scopeKey);
    if (!bucket || bucket.quarantined || bucket.redoStack.length === 0) {
      return { ok: false, error: "やり直せる履歴がありません。" };
    }
    const nextBuckets = cloneBucketsMap(prevBuckets);
    const nextBucket = getOrCreateBucket(nextBuckets, scopeKey);
    const entry = nextBucket.redoStack.pop();
    if (!entry) return { ok: false, error: "やり直せる履歴がありません。" };
    nextBucket.undoStack.push({
      config: clonePseConfig(nextBucket.config),
      updatedAt: nextBucket.updatedAt,
    });
    nextBucket.config = clonePseConfig(entry.config);
    nextBucket.updatedAt = entry.updatedAt;
    const saved = persistWithThreePointRollback(
      nextBuckets,
      prevBuckets,
      storageCorrupted,
      corruptedRawCache,
      lastError,
    );
    if (!saved.ok) return saved;
    return { ok: true, value: clonePseConfig(entry.config) };
  },

  clearQuarantine(rawScopeKey: string | null | undefined): PseValidationResult<void> {
    hydrateFromStorage();
    const scopeKey = normalizeProjectScopeKey(rawScopeKey);
    const prevBuckets = cloneBucketsMap(buckets);
    const prevCorrupted = storageCorrupted;
    const prevCorruptedRaw = corruptedRawCache;
    const prevError = lastError;

    const nextBuckets = new Map<string, ScopeBucket>();
    if (prevCorrupted) {
      // Top-level corruption clear initializes fresh store for all scopes
      nextBuckets.set(scopeKey, createEmptyBucket());
    } else {
      for (const [k, v] of prevBuckets.entries()) {
        if (k === scopeKey) {
          nextBuckets.set(k, createEmptyBucket());
        } else {
          nextBuckets.set(k, cloneBucket(v));
        }
      }
      if (!nextBuckets.has(scopeKey)) {
        nextBuckets.set(scopeKey, createEmptyBucket());
      }
    }

    return persistWithThreePointRollback(
      nextBuckets,
      prevBuckets,
      prevCorrupted,
      prevCorruptedRaw,
      prevError,
    );
  },

  resetMemoryCacheForTests(): void {
    hydrated = false;
    storageCorrupted = false;
    corruptedRawCache = null;
    lastError = null;
    buckets = new Map();
    clearCaches();
  },
};
