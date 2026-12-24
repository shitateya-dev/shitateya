import { useSyncExternalStore } from "react";
import {
  areDbbConfigsEqual,
  cloneDbbConfig,
  createDefaultDbbConfig,
  createSampleDbbConfig,
  DBB_MAX_STORAGE_BYTES,
  DBB_MAX_STORAGE_DEPTH,
  DBB_MAX_STORAGE_NODES,
  DBB_QUARANTINE_SCHEMA,
  DBB_QUARANTINE_VERSION,
  DBB_STORAGE_SCHEMA,
  DBB_STORAGE_VERSION,
  DBB_UNDO_LIMIT,
  type DbbConfig,
  type DbbSampleId,
  type DbbValidationResult,
  encodeProjectScopeKey,
  importDeliveryBitrateBudgetJson,
  isPlainObject,
  scanStrictJsonText,
  utf8ByteLength,
  validateDbbConfig,
} from "./deliveryBitrateBudgetEngine";

export const DBB_STORAGE_KEY = "shitateya.deliveryBitrateBudget.v1";
export const DBB_QUARANTINE_STORAGE_KEY = "shitateya.deliveryBitrateBudget.quarantine.v1";

interface QuarantinedScopeEntry {
  readonly raw: unknown;
  readonly reason: string;
}

interface DbbHistoryEntry {
  readonly config: DbbConfig;
  readonly updatedAt: string;
}

interface ScopeBucket {
  config: DbbConfig;
  updatedAt: string;
  undoStack: DbbHistoryEntry[];
  redoStack: DbbHistoryEntry[];
  quarantined: QuarantinedScopeEntry | null;
}

export interface DbbProjectSnapshot {
  readonly scopeKey: string;
  readonly config: DbbConfig;
  readonly updatedAt: string;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly quarantineReason: string | null;
  readonly storageCorrupted: boolean;
  readonly mainCorrupted: boolean;
  readonly quarantineCorrupted: boolean;
  readonly lastError: string | null;
}

const DEFAULT_UPDATED_AT = "2026-12-24T00:00:00.000Z";

let hydrated = false;
let mainCorrupted = false;
let quarantineCorrupted = false;
let mainRawCache: string | null = null;
let quarantineRawCache: string | null = null;
let lastError: string | null = null;
let buckets = new Map<string, ScopeBucket>();
let snapshotCache = new Map<string, DbbProjectSnapshot>();
const listeners = new Set<() => void>();

function resolveStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) return null;
    const s = globalThis.localStorage;
    if (
      !s ||
      typeof s.getItem !== "function" ||
      typeof s.setItem !== "function" ||
      typeof s.removeItem !== "function"
    ) {
      return null;
    }
    return s;
  } catch {
    return null;
  }
}

function createEmptyBucket(): ScopeBucket {
  return {
    config: createDefaultDbbConfig(),
    updatedAt: DEFAULT_UPDATED_AT,
    undoStack: [],
    redoStack: [],
    quarantined: null,
  };
}

function cloneBucket(b: ScopeBucket): ScopeBucket {
  return {
    config: cloneDbbConfig(b.config),
    updatedAt: b.updatedAt,
    undoStack: b.undoStack.map((e) => ({
      config: cloneDbbConfig(e.config),
      updatedAt: e.updatedAt,
    })),
    redoStack: b.redoStack.map((e) => ({
      config: cloneDbbConfig(e.config),
      updatedAt: e.updatedAt,
    })),
    quarantined: b.quarantined ? { raw: b.quarantined.raw, reason: b.quarantined.reason } : null,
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

function readKeyRaw(
  storage: Storage,
  key: string,
): { ok: true; raw: string | null } | { ok: false } {
  try {
    const raw = storage.getItem(key);
    return { ok: true, raw: typeof raw === "string" ? raw : null };
  } catch {
    return { ok: false };
  }
}

function serializeMainBuckets(src: Map<string, ScopeBucket>): string {
  const scopes: Array<{
    readonly scopeKey: string;
    readonly config: DbbConfig;
    readonly updatedAt: string;
  }> = [];
  for (const [scopeKey, bucket] of src.entries()) {
    if (!bucket.quarantined) {
      scopes.push({
        scopeKey,
        config: cloneDbbConfig(bucket.config),
        updatedAt: bucket.updatedAt,
      });
    }
  }
  const root = Object.create(null) as Record<string, unknown>;
  root.schema = DBB_STORAGE_SCHEMA;
  root.version = DBB_STORAGE_VERSION;
  root.scopes = scopes;
  return JSON.stringify(root);
}

function serializeQuarantineBuckets(src: Map<string, ScopeBucket>): string | null {
  const entries: Array<{
    readonly scopeKey: string;
    readonly raw: unknown;
    readonly reason: string;
  }> = [];
  for (const [scopeKey, bucket] of src.entries()) {
    if (bucket.quarantined) {
      entries.push({
        scopeKey,
        raw: bucket.quarantined.raw,
        reason: bucket.quarantined.reason,
      });
    }
  }
  if (entries.length === 0) return null;
  const root = Object.create(null) as Record<string, unknown>;
  root.schema = DBB_QUARANTINE_SCHEMA;
  root.version = DBB_QUARANTINE_VERSION;
  root.entries = entries;
  return JSON.stringify(root);
}

function countJsonNodesBounded(value: unknown, maxNodes: number): number {
  let count = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const cur = stack.pop();
    count += 1;
    if (count > maxNodes) return count;
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i += 1) stack.push(cur[i]);
    } else if (isPlainObject(cur)) {
      const keys = Object.keys(cur);
      for (let i = 0; i < keys.length; i += 1) stack.push(cur[keys[i]]);
    }
  }
  return count;
}

function hasExactKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(obj);
  if (keys.length !== allowed.length) return false;
  for (const k of allowed) {
    if (!Object.hasOwn(obj, k)) return false;
  }
  return true;
}

function hydrateFromStorage() {
  if (hydrated) return;
  const storage = resolveStorage();
  if (!storage) return;

  const mainRead = readKeyRaw(storage, DBB_STORAGE_KEY);
  const quarRead = readKeyRaw(storage, DBB_QUARANTINE_STORAGE_KEY);
  hydrated = true;
  clearCaches();

  if (!mainRead.ok || !quarRead.ok) {
    hydrated = false;
    mainCorrupted = !mainRead.ok;
    quarantineCorrupted = !quarRead.ok;
    mainRawCache = mainRead.ok ? mainRead.raw : null;
    quarantineRawCache = quarRead.ok ? quarRead.raw : null;
    lastError = "保存データの読み取りに失敗したため、元データを保護して起動しました。";
    clearCaches();
    return;
  }

  mainRawCache = mainRead.raw;
  quarantineRawCache = quarRead.raw;

  const nextBuckets = new Map<string, ScopeBucket>();
  let nextMainCorrupted = false;
  let nextQuarCorrupted = false;
  const errors: string[] = [];

  // 1. Hydrate main key
  if (mainRead.raw !== null) {
    const scanned = scanStrictJsonText(mainRead.raw, {
      maxBytes: DBB_MAX_STORAGE_BYTES,
      maxNodes: DBB_MAX_STORAGE_NODES,
      maxDepth: DBB_MAX_STORAGE_DEPTH,
      allowTopLevelQuarantine: false,
    });
    if (!scanned.ok || !isPlainObject(scanned.value)) {
      nextMainCorrupted = true;
      errors.push(
        scanned.ok
          ? "通常保存領域の形式が破損しています。"
          : `通常保存領域破損（${scanned.error}）`,
      );
    } else {
      const root = scanned.value;
      if (
        !hasExactKeys(root, ["schema", "version", "scopes"]) ||
        root.schema !== DBB_STORAGE_SCHEMA ||
        root.version !== DBB_STORAGE_VERSION ||
        !Array.isArray(root.scopes)
      ) {
        nextMainCorrupted = true;
        errors.push("通常保存領域のスキーマまたは必須項目が不正です。");
      } else {
        let scopesValid = true;
        for (const item of root.scopes) {
          if (
            !isPlainObject(item) ||
            !hasExactKeys(item, ["scopeKey", "config", "updatedAt"]) ||
            typeof item.scopeKey !== "string" ||
            typeof item.updatedAt !== "string"
          ) {
            scopesValid = false;
            break;
          }
          const cfgRes = validateDbbConfig(item.config);
          if (!cfgRes.ok) {
            nextBuckets.set(item.scopeKey, {
              ...createEmptyBucket(),
              quarantined: { raw: item, reason: cfgRes.error },
            });
          } else {
            nextBuckets.set(item.scopeKey, {
              config: cfgRes.value,
              updatedAt: item.updatedAt.length <= 40 ? item.updatedAt : DEFAULT_UPDATED_AT,
              undoStack: [],
              redoStack: [],
              quarantined: null,
            });
          }
        }
        if (!scopesValid) {
          nextMainCorrupted = true;
          errors.push("通常保存領域の作品エントリ形式が破損しています。");
        }
      }
    }
  }

  // 2. Non-destructively hydrate quarantine key independently
  if (quarRead.raw !== null) {
    const scannedQ = scanStrictJsonText(quarRead.raw, {
      maxBytes: DBB_MAX_STORAGE_BYTES,
      maxNodes: DBB_MAX_STORAGE_NODES,
      maxDepth: DBB_MAX_STORAGE_DEPTH,
      allowTopLevelQuarantine: false,
    });
    if (!scannedQ.ok || !isPlainObject(scannedQ.value)) {
      nextQuarCorrupted = true;
      errors.push(
        scannedQ.ok
          ? "隔離保存領域の形式が破損しています。"
          : `隔離保存領域破損（${scannedQ.error}）`,
      );
    } else {
      const qRoot = scannedQ.value;
      if (
        !hasExactKeys(qRoot, ["schema", "version", "entries"]) ||
        qRoot.schema !== DBB_QUARANTINE_SCHEMA ||
        qRoot.version !== DBB_QUARANTINE_VERSION ||
        !Array.isArray(qRoot.entries)
      ) {
        nextQuarCorrupted = true;
        errors.push("隔離保存領域のスキーマまたは必須項目が不正です。");
      } else {
        let qValid = true;
        for (const item of qRoot.entries) {
          if (
            !isPlainObject(item) ||
            !hasExactKeys(item, ["scopeKey", "raw", "reason"]) ||
            typeof item.scopeKey !== "string" ||
            typeof item.reason !== "string"
          ) {
            qValid = false;
            break;
          }
          const existing = nextBuckets.get(item.scopeKey) ?? createEmptyBucket();
          existing.quarantined = { raw: item.raw, reason: item.reason };
          nextBuckets.set(item.scopeKey, existing);
        }
        if (!qValid) {
          nextQuarCorrupted = true;
          errors.push("隔離保存領域のエントリ形式が破損しています。");
        }
      }
    }
  }

  buckets = nextBuckets;
  mainCorrupted = nextMainCorrupted;
  quarantineCorrupted = nextQuarCorrupted;
  lastError = errors.length > 0 ? errors.join(" / ") : null;
}

interface DualPersistPrevState {
  readonly buckets: Map<string, ScopeBucket>;
  readonly mainCorrupted: boolean;
  readonly quarantineCorrupted: boolean;
  readonly mainRawCache: string | null;
  readonly quarantineRawCache: string | null;
  readonly lastError: string | null;
}

function capturePrevState(): DualPersistPrevState {
  return {
    buckets: cloneBucketsMap(buckets),
    mainCorrupted,
    quarantineCorrupted,
    mainRawCache,
    quarantineRawCache,
    lastError,
  };
}

function restoreMemoryState(prev: DualPersistPrevState) {
  buckets = prev.buckets;
  mainCorrupted = prev.mainCorrupted;
  quarantineCorrupted = prev.quarantineCorrupted;
  mainRawCache = prev.mainRawCache;
  quarantineRawCache = prev.quarantineRawCache;
  // Unconditionally restore prev.lastError per 3-point rollback contract
  lastError = prev.lastError;
}

function restoreSingleStorageKey(storage: Storage, key: string, prevRaw: string | null): boolean {
  try {
    if (prevRaw !== null) {
      storage.setItem(key, prevRaw);
    } else {
      storage.removeItem(key);
    }
    const verify = readKeyRaw(storage, key);
    return verify.ok && verify.raw === prevRaw;
  } catch {
    return false;
  }
}

function persistBothKeysWithRollback(
  nextBuckets: Map<string, ScopeBucket>,
  prev: DualPersistPrevState,
  nextMainCorrupted = false,
  nextQuarCorrupted = false,
): DbbValidationResult<void> {
  const storage = resolveStorage();
  if (!storage) {
    buckets = nextBuckets;
    mainCorrupted = nextMainCorrupted;
    quarantineCorrupted = nextQuarCorrupted;
    mainRawCache = null;
    quarantineRawCache = null;
    lastError = null;
    emit();
    return { ok: true, value: undefined };
  }

  if (!hydrated) {
    restoreMemoryState(prev);
    emit();
    return {
      ok: false,
      error: "保存領域の初期化が完了していないため、書き込みを中止し元データを保持しました。",
    };
  }

  // Reject early if prior read fails (never overwrite/remove blindly)
  const prevMainRead = readKeyRaw(storage, DBB_STORAGE_KEY);
  const prevQuarRead = readKeyRaw(storage, DBB_QUARANTINE_STORAGE_KEY);
  if (!prevMainRead.ok || !prevQuarRead.ok) {
    restoreMemoryState(prev);
    emit();
    return {
      ok: false,
      error: "保存領域を読み取れなかったため、変更を中止し元データを保持しました。",
    };
  }

  let nextMainRaw: string;
  let nextQuarRaw: string | null;
  try {
    nextMainRaw = serializeMainBuckets(nextBuckets);
    nextQuarRaw = serializeQuarantineBuckets(nextBuckets);
  } catch {
    restoreMemoryState(prev);
    emit();
    return { ok: false, error: "保存データの直列化に失敗したため、変更を巻き戻しました。" };
  }

  const totalBytes =
    utf8ByteLength(nextMainRaw) + (nextQuarRaw !== null ? utf8ByteLength(nextQuarRaw) : 0);
  if (totalBytes > DBB_MAX_STORAGE_BYTES) {
    restoreMemoryState(prev);
    emit();
    return {
      ok: false,
      error: "保存データ合算サイズが上限（4 MiB）を超えるため、変更を巻き戻しました。",
    };
  }

  const mainObj = JSON.parse(nextMainRaw) as unknown;
  const quarObj = nextQuarRaw !== null ? (JSON.parse(nextQuarRaw) as unknown) : null;
  const totalNodes =
    countJsonNodesBounded(mainObj, DBB_MAX_STORAGE_NODES + 1) +
    (quarObj !== null ? countJsonNodesBounded(quarObj, DBB_MAX_STORAGE_NODES + 1) : 0);
  if (totalNodes > DBB_MAX_STORAGE_NODES) {
    restoreMemoryState(prev);
    emit();
    return {
      ok: false,
      error: "保存データ合算ノード数が上限（100,000）を超えるため、変更を巻き戻しました。",
    };
  }

  const rollbackBoth = (): boolean => {
    const okMain = restoreSingleStorageKey(storage, DBB_STORAGE_KEY, prevMainRead.raw);
    const okQuar = restoreSingleStorageKey(storage, DBB_QUARANTINE_STORAGE_KEY, prevQuarRead.raw);
    return okMain && okQuar;
  };

  try {
    storage.setItem(DBB_STORAGE_KEY, nextMainRaw);
    if (nextQuarRaw !== null) {
      storage.setItem(DBB_QUARANTINE_STORAGE_KEY, nextQuarRaw);
    } else {
      storage.removeItem(DBB_QUARANTINE_STORAGE_KEY);
    }
  } catch {
    const restored = rollbackBoth();
    restoreMemoryState(prev);
    emit();
    return {
      ok: false,
      error: restored
        ? "保存に失敗したため、両キー・メモリ・履歴を直前状態へ巻き戻しました。"
        : "保存および元データの復元に失敗しました。メモリと保存領域が不一致の可能性があります。",
    };
  }

  const readBackMain = readKeyRaw(storage, DBB_STORAGE_KEY);
  const readBackQuar = readKeyRaw(storage, DBB_QUARANTINE_STORAGE_KEY);
  if (
    !readBackMain.ok ||
    readBackMain.raw !== nextMainRaw ||
    !readBackQuar.ok ||
    readBackQuar.raw !== nextQuarRaw
  ) {
    const restored = rollbackBoth();
    restoreMemoryState(prev);
    emit();
    return {
      ok: false,
      error: restored
        ? "保存後の読み戻し検証に失敗したため、両キー・メモリ・履歴を直前状態へ巻き戻しました。"
        : "読み戻し検証と元データの復元に失敗しました。メモリと保存領域が不一致の可能性があります。",
    };
  }

  buckets = nextBuckets;
  mainCorrupted = nextMainCorrupted;
  quarantineCorrupted = nextQuarCorrupted;
  mainRawCache = nextMainRaw;
  quarantineRawCache = nextQuarRaw;
  lastError = null;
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

export function getDbbProjectSnapshot(rawScopeKey?: string | null): DbbProjectSnapshot {
  hydrateFromStorage();
  const scopeKey = encodeProjectScopeKey(rawScopeKey);
  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;

  const bucket = buckets.get(scopeKey) ?? createEmptyBucket();
  const snap: DbbProjectSnapshot = {
    scopeKey,
    config: cloneDbbConfig(bucket.config),
    updatedAt: bucket.updatedAt,
    undoCount: bucket.undoStack.length,
    redoCount: bucket.redoStack.length,
    quarantined: bucket.quarantined !== null,
    quarantineReason: bucket.quarantined?.reason ?? null,
    storageCorrupted: mainCorrupted || quarantineCorrupted,
    mainCorrupted,
    quarantineCorrupted,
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

export function useDeliveryBitrateBudgetProject(rawScopeKey?: string | null): DbbProjectSnapshot {
  return useSyncExternalStore(
    subscribe,
    () => getDbbProjectSnapshot(rawScopeKey),
    () => getDbbProjectSnapshot(rawScopeKey),
  );
}

function commitMutation(
  rawScopeKey: string | null | undefined,
  nextConfigCandidate: DbbConfig,
  recordUndo = true,
): DbbValidationResult<DbbConfig> {
  hydrateFromStorage();
  const scopeKey = encodeProjectScopeKey(rawScopeKey);

  if (mainCorrupted || quarantineCorrupted) {
    return {
      ok: false,
      error:
        "保存領域が破損しているため通常書き込みをブロックしています。先に隔離解除を実行してください。",
    };
  }

  const prev = capturePrevState();
  const current = prev.buckets.get(scopeKey);
  if (current?.quarantined) {
    return {
      ok: false,
      error: "この作品のデータは破損により隔離されています。先に隔離を解除してください。",
    };
  }

  const validated = validateDbbConfig(nextConfigCandidate);
  if (!validated.ok) return validated;

  const currConfig = current?.config ?? createDefaultDbbConfig();
  if (areDbbConfigsEqual(currConfig, validated.value)) {
    return { ok: true, value: cloneDbbConfig(currConfig) };
  }

  const nextBuckets = cloneBucketsMap(prev.buckets);
  const bucket = getOrCreateBucket(nextBuckets, scopeKey);
  if (recordUndo) {
    bucket.undoStack.push({
      config: cloneDbbConfig(bucket.config),
      updatedAt: bucket.updatedAt,
    });
    if (bucket.undoStack.length > DBB_UNDO_LIMIT) {
      bucket.undoStack.splice(0, bucket.undoStack.length - DBB_UNDO_LIMIT);
    }
    bucket.redoStack = [];
  }
  bucket.config = cloneDbbConfig(validated.value);
  bucket.updatedAt = new Date().toISOString();

  const saved = persistBothKeysWithRollback(nextBuckets, prev, false, false);
  if (!saved.ok) return saved;
  return { ok: true, value: cloneDbbConfig(validated.value) };
}

export const deliveryBitrateBudgetActions = {
  updateConfig(
    rawScopeKey: string | null | undefined,
    updater: (prev: DbbConfig) => DbbConfig,
  ): DbbValidationResult<DbbConfig> {
    hydrateFromStorage();
    const scopeKey = encodeProjectScopeKey(rawScopeKey);
    const current = buckets.get(scopeKey)?.config ?? createDefaultDbbConfig();
    return commitMutation(rawScopeKey, updater(cloneDbbConfig(current)), true);
  },

  applySample(
    rawScopeKey: string | null | undefined,
    sampleId: DbbSampleId,
  ): DbbValidationResult<DbbConfig> {
    hydrateFromStorage();
    return commitMutation(rawScopeKey, createSampleDbbConfig(sampleId), true);
  },

  resetScope(rawScopeKey: string | null | undefined): DbbValidationResult<DbbConfig> {
    hydrateFromStorage();
    return commitMutation(rawScopeKey, createDefaultDbbConfig(), true);
  },

  importPack(
    rawScopeKey: string | null | undefined,
    rawJson: string,
  ): DbbValidationResult<DbbConfig> {
    hydrateFromStorage();
    const parsed = importDeliveryBitrateBudgetJson(rawJson);
    if (!parsed.ok) return parsed;
    return commitMutation(rawScopeKey, parsed.value, true);
  },

  undo(rawScopeKey: string | null | undefined): DbbValidationResult<DbbConfig> {
    hydrateFromStorage();
    const scopeKey = encodeProjectScopeKey(rawScopeKey);
    if (mainCorrupted || quarantineCorrupted) {
      return { ok: false, error: "保存領域が破損しているため元に戻せません。" };
    }
    const prev = capturePrevState();
    const bucket = prev.buckets.get(scopeKey);
    if (!bucket || bucket.quarantined || bucket.undoStack.length === 0) {
      return { ok: false, error: "元に戻せる履歴がありません。" };
    }
    const nextBuckets = cloneBucketsMap(prev.buckets);
    const nextBucket = getOrCreateBucket(nextBuckets, scopeKey);
    const entry = nextBucket.undoStack.pop();
    if (!entry) return { ok: false, error: "元に戻せる履歴がありません。" };
    nextBucket.redoStack.push({
      config: cloneDbbConfig(nextBucket.config),
      updatedAt: nextBucket.updatedAt,
    });
    nextBucket.config = cloneDbbConfig(entry.config);
    nextBucket.updatedAt = entry.updatedAt;
    const saved = persistBothKeysWithRollback(nextBuckets, prev, false, false);
    if (!saved.ok) return saved;
    return { ok: true, value: cloneDbbConfig(entry.config) };
  },

  redo(rawScopeKey: string | null | undefined): DbbValidationResult<DbbConfig> {
    hydrateFromStorage();
    const scopeKey = encodeProjectScopeKey(rawScopeKey);
    if (mainCorrupted || quarantineCorrupted) {
      return { ok: false, error: "保存領域が破損しているためやり直せません。" };
    }
    const prev = capturePrevState();
    const bucket = prev.buckets.get(scopeKey);
    if (!bucket || bucket.quarantined || bucket.redoStack.length === 0) {
      return { ok: false, error: "やり直せる履歴がありません。" };
    }
    const nextBuckets = cloneBucketsMap(prev.buckets);
    const nextBucket = getOrCreateBucket(nextBuckets, scopeKey);
    const entry = nextBucket.redoStack.pop();
    if (!entry) return { ok: false, error: "やり直せる履歴がありません。" };
    nextBucket.undoStack.push({
      config: cloneDbbConfig(nextBucket.config),
      updatedAt: nextBucket.updatedAt,
    });
    nextBucket.config = cloneDbbConfig(entry.config);
    nextBucket.updatedAt = entry.updatedAt;
    const saved = persistBothKeysWithRollback(nextBuckets, prev, false, false);
    if (!saved.ok) return saved;
    return { ok: true, value: cloneDbbConfig(entry.config) };
  },

  clearScopeQuarantine(rawScopeKey: string | null | undefined): DbbValidationResult<void> {
    hydrateFromStorage();
    if (mainCorrupted || quarantineCorrupted) {
      return deliveryBitrateBudgetActions.clearTopLevelCorruption(rawScopeKey);
    }
    const scopeKey = encodeProjectScopeKey(rawScopeKey);
    const prev = capturePrevState();
    const nextBuckets = cloneBucketsMap(prev.buckets);
    nextBuckets.set(scopeKey, createEmptyBucket());
    return persistBothKeysWithRollback(nextBuckets, prev, false, false);
  },

  clearTopLevelCorruption(rawScopeKey?: string | null): DbbValidationResult<void> {
    hydrateFromStorage();
    const scopeKey = encodeProjectScopeKey(rawScopeKey);
    const prev = capturePrevState();
    // Avoid deadlock when BOTH main & quarantine keys are corrupted.
    // When only quarantine key is corrupted, preserve healthy non-quarantined scopes from main key.
    const nextBuckets = new Map<string, ScopeBucket>();
    if (!prev.mainCorrupted && prev.quarantineCorrupted) {
      for (const [k, v] of prev.buckets.entries()) {
        if (!v.quarantined) {
          nextBuckets.set(k, cloneBucket(v));
        }
      }
    }
    if (!nextBuckets.has(scopeKey)) {
      nextBuckets.set(scopeKey, createEmptyBucket());
    }
    return persistBothKeysWithRollback(nextBuckets, prev, false, false);
  },

  resetMemoryCacheForTests(): void {
    hydrated = false;
    mainCorrupted = false;
    quarantineCorrupted = false;
    mainRawCache = null;
    quarantineRawCache = null;
    lastError = null;
    buckets = new Map();
    clearCaches();
  },
};
