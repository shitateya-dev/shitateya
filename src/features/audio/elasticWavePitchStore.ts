/**
 * Scope-isolated persistence store for Elastic Wave & Pitch Shift Studio (Issue #1310).
 *
 * Security & durability contracts:
 * - Scope key normalization encodes optional `projectId` / `trackId` / `clipScopeKey` / `scopeKey`
 *   with `encodeURIComponent` and `|` separator (zero collision, default `"__default__"`).
 * - Internal memory uses `Map` and serialized records use `Object.create(null)` + `Object.hasOwn`
 *   so polluted keys (`__proto__`, `constructor`, `prototype`, `toString`, `hasOwnProperty`, `valueOf`)
 *   never pollute `Object.prototype` or collide with built-in methods.
 * - Unhydrated / SSR / `SecurityError` safety (`if (!storage) return;` BEFORE `hydrated = true`).
 * - Read-only hydration (zero `localStorage.setItem` calls during render or initial load,
 *   even when stored data is corrupted or quarantined).
 * - Strict separation between:
 *   - Single pack JSON limits: 1,048,576 B UTF-8 / 10,000 nodes / depth 16
 *   - Combined storage limits: 4,194,304 B (4 MiB) / 100,000 nodes / depth 16
 *     (enforced on BOTH load AND pre-write, INCLUDING `__quarantined`).
 * - Top-level corruption (`readOnlyCacheCorrupted`) preserves raw bytes non-destructively.
 * - Per-scope corruption isolates ONLY the broken scope inside `__quarantined` while keeping
 *   healthy sibling scopes readable/writable and preserving `__quarantined` across sibling saves.
 * - Full 3-point rollback (memory + Undo/Redo history + storage) on ALL persistence write paths
 *   (commit, import, quarantine clear, top-level corruption clear), distinguishing absent key
 *   (`removeItem`), valid previous string (restore), and corrupted raw bytes (preserve).
 */

import { useSyncExternalStore } from "react";
import {
  cloneElasticParams,
  createDefaultElasticParams,
  ELASTIC_SIMULATION_LABEL,
  type ElasticWavePitchParams,
  MAX_ELASTIC_JSON_DEPTH,
  MAX_ELASTIC_PACK_BYTES,
  MAX_ELASTIC_PACK_NODES,
  paramsEqual,
  scanStrictJson,
  validateElasticParams,
} from "./elasticWavePitchEngine";

export { MAX_ELASTIC_JSON_DEPTH, MAX_ELASTIC_PACK_BYTES, MAX_ELASTIC_PACK_NODES };

export const ELASTIC_STORAGE_KEY = "shitateya.audio.elasticWavePitch.v1";
export const ELASTIC_PACK_FORMAT = "shitateya-elastic-wave-pack";
export const ELASTIC_PACK_VERSION = 1;
export const MAX_ELASTIC_HISTORY = 50;

export const MAX_ELASTIC_STORAGE_BYTES = 4_194_304; // 4 MiB UTF-8
export const MAX_ELASTIC_STORAGE_NODES = 100_000;
export const MAX_ELASTIC_STORAGE_DEPTH = 16;

export interface ElasticScopeParts {
  readonly scopeKey?: string;
  readonly projectId?: string;
  readonly trackId?: string;
  readonly clipScopeKey?: string;
}

export interface ElasticStoreResult {
  readonly ok: boolean;
  readonly error: string | null;
}

export interface ElasticHistoryBucket {
  readonly current: ElasticWavePitchParams;
  readonly past: readonly ElasticWavePitchParams[];
  readonly future: readonly ElasticWavePitchParams[];
}

export interface ElasticScopeSnapshot {
  readonly scopeKey: string;
  readonly params: ElasticWavePitchParams;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly historyCount: number;
  readonly quarantined: boolean;
  readonly readOnlyCacheCorrupted: boolean;
  readonly recoveryNotice: string | null;
}

const ALLOWED_PACK_KEYS = new Set([
  "format",
  "version",
  "simulationNotice",
  "scopeKey",
  "exportedAt",
  "params",
]);
const ALLOWED_STORAGE_KEYS = new Set(["version", "scopes", "__quarantined"]);

export function normalizeElasticScopeKey(input?: string | ElasticScopeParts | null): string {
  if (typeof input === "string") {
    const trimmed = input.trim();
    return trimmed.length > 0 ? trimmed.slice(0, 256) : "__default__";
  }
  if (!input) return "__default__";
  if (typeof input.scopeKey === "string" && input.scopeKey.trim().length > 0) {
    return input.scopeKey.trim().slice(0, 256);
  }
  const parts: string[] = [];
  if (typeof input.projectId === "string" && input.projectId.trim().length > 0) {
    parts.push(`p=${encodeURIComponent(input.projectId.trim().slice(0, 128))}`);
  }
  if (typeof input.trackId === "string" && input.trackId.trim().length > 0) {
    parts.push(`t=${encodeURIComponent(input.trackId.trim().slice(0, 128))}`);
  }
  if (typeof input.clipScopeKey === "string" && input.clipScopeKey.trim().length > 0) {
    parts.push(`c=${encodeURIComponent(input.clipScopeKey.trim().slice(0, 128))}`);
  }
  return parts.length > 0 ? parts.join("|") : "__default__";
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined") return null;
    const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    if (!desc) return null;
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    if (!ls || typeof ls.getItem !== "function" || typeof ls.setItem !== "function") {
      return null;
    }
    return ls;
  } catch {
    return null;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function makeNullRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}

const FORBIDDEN_RAW_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ESCAPE_KEY_PREFIX = "__esc__:";

function encodeStorageScopeKey(scopeKey: string): string {
  if (FORBIDDEN_RAW_KEYS.has(scopeKey) || scopeKey.startsWith(ESCAPE_KEY_PREFIX)) {
    return `${ESCAPE_KEY_PREFIX}${scopeKey}`;
  }
  return scopeKey;
}

function decodeStorageScopeKey(storageKey: string): string {
  if (storageKey.startsWith(ESCAPE_KEY_PREFIX)) {
    return storageKey.slice(ESCAPE_KEY_PREFIX.length);
  }
  return storageKey;
}

// ---------------------------------------------------------------------------
// Module-level store state (Map for memory isolation, null-proto for JSON)
// ---------------------------------------------------------------------------

let hydrated = false;
let readOnlyCacheCorrupted = false;
let topLevelRecoveryNotice: string | null = null;
let rawPreservedOnLoad: string | null = null;

const buckets = new Map<string, ElasticHistoryBucket>();
const quarantinedEntries = new Map<string, unknown>();
const listeners = new Set<() => void>();
const snapshotCache = new Map<string, ElasticScopeSnapshot>();

function invalidateSnapshots(): void {
  snapshotCache.clear();
}

function notify(): void {
  invalidateSnapshots();
  for (const listener of listeners) {
    listener();
  }
}

function getOrCreateBucket(scopeKey: string): ElasticHistoryBucket {
  const existing = buckets.get(scopeKey);
  if (existing) return existing;
  const created: ElasticHistoryBucket = {
    current: createDefaultElasticParams(),
    past: [],
    future: [],
  };
  buckets.set(scopeKey, created);
  return created;
}

function cloneBucketsMap(): Map<string, ElasticHistoryBucket> {
  const copy = new Map<string, ElasticHistoryBucket>();
  for (const [k, b] of buckets.entries()) {
    copy.set(k, {
      current: cloneElasticParams(b.current),
      past: b.past.map(cloneElasticParams),
      future: b.future.map(cloneElasticParams),
    });
  }
  return copy;
}

function restoreBucketsMap(prev: Map<string, ElasticHistoryBucket>): void {
  buckets.clear();
  for (const [k, b] of prev.entries()) {
    buckets.set(k, b);
  }
}

function cloneQuarantineMap(): Map<string, unknown> {
  return new Map(quarantinedEntries.entries());
}

function restoreQuarantineMap(prev: Map<string, unknown>): void {
  quarantinedEntries.clear();
  for (const [k, v] of prev.entries()) {
    quarantinedEntries.set(k, v);
  }
}

/**
 * Read-only hydration from `localStorage`. Never calls `setItem` or `removeItem`.
 * Returns `false` if storage was unavailable or threw `SecurityError`.
 */
function hydrateFromStorage(): boolean {
  if (hydrated) return true;
  const storage = getSafeStorage();
  if (!storage) return false;

  let raw: string | null;
  try {
    raw = storage.getItem(ELASTIC_STORAGE_KEY);
  } catch {
    return false;
  }

  hydrated = true;
  rawPreservedOnLoad = raw;

  if (raw === null || raw.length === 0) {
    return true;
  }

  const scan = scanStrictJson(raw, {
    maxBytes: MAX_ELASTIC_STORAGE_BYTES,
    maxNodes: MAX_ELASTIC_STORAGE_NODES,
    maxDepth: MAX_ELASTIC_STORAGE_DEPTH,
  });
  if (!scan.ok) {
    readOnlyCacheCorrupted = true;
    topLevelRecoveryNotice = `保存データが破損しているため読取専用で保護しています（${scan.error ?? "形式不正"}）。明示的に解除するまで通常保存を停止します。`;
    invalidateSnapshots();
    return true;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    readOnlyCacheCorrupted = true;
    topLevelRecoveryNotice =
      "保存データの解析に失敗したため読取専用で保護しています。明示的に解除するまで通常保存を停止します。";
    invalidateSnapshots();
    return true;
  }

  if (!isPlainRecord(parsed)) {
    readOnlyCacheCorrupted = true;
    topLevelRecoveryNotice =
      "保存データの構造が不正なため読取専用で保護しています。明示的に解除するまで通常保存を停止します。";
    invalidateSnapshots();
    return true;
  }

  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_STORAGE_KEYS.has(key)) {
      readOnlyCacheCorrupted = true;
      topLevelRecoveryNotice =
        "保存データに未知のトップレベル項目が含まれるため読取専用で保護しています。";
      invalidateSnapshots();
      return true;
    }
  }

  if (parsed.version !== ELASTIC_PACK_VERSION || !isPlainRecord(parsed.scopes)) {
    readOnlyCacheCorrupted = true;
    topLevelRecoveryNotice =
      "保存データのバージョンまたは形式が不正なため読取専用で保護しています。";
    invalidateSnapshots();
    return true;
  }

  if (Object.hasOwn(parsed, "__quarantined")) {
    if (!isPlainRecord(parsed.__quarantined)) {
      readOnlyCacheCorrupted = true;
      topLevelRecoveryNotice = "保存データの隔離領域が不正なため読取専用で保護しています。";
      invalidateSnapshots();
      return true;
    }
    for (const qk of Object.keys(parsed.__quarantined)) {
      quarantinedEntries.set(
        decodeStorageScopeKey(qk),
        (parsed.__quarantined as Record<string, unknown>)[qk],
      );
    }
  }

  for (const sk of Object.keys(parsed.scopes)) {
    const rawBucket = (parsed.scopes as Record<string, unknown>)[sk];
    const decodedKey = decodeStorageScopeKey(sk);
    const check = validateElasticParams(rawBucket, { strictKeys: true });
    if (check.ok && check.value) {
      buckets.set(decodedKey, {
        current: cloneElasticParams(check.value),
        past: [],
        future: [],
      });
    } else {
      // Per-scope quarantine (read-only on load; never mutates storage automatically)
      quarantinedEntries.set(decodedKey, rawBucket);
    }
  }

  invalidateSnapshots();
  return true;
}

function serializePayload(): string {
  const scopesObj = makeNullRecord<ElasticWavePitchParams>();
  for (const [k, b] of buckets.entries()) {
    if (quarantinedEntries.has(k)) continue;
    scopesObj[encodeStorageScopeKey(k)] = cloneElasticParams(b.current);
  }
  const qObj = makeNullRecord<unknown>();
  for (const [k, v] of quarantinedEntries.entries()) {
    qObj[encodeStorageScopeKey(k)] = v;
  }
  return JSON.stringify({
    version: ELASTIC_PACK_VERSION,
    scopes: scopesObj,
    __quarantined: qObj,
  });
}

function persistWithRollback(
  prevBuckets: Map<string, ElasticHistoryBucket>,
  prevQuarantine: Map<string, unknown>,
  prevReadOnly: boolean,
  prevTopNotice: string | null,
  prevRawOnLoad: string | null,
  mode: "normal" | "clearTopLevel",
): ElasticStoreResult {
  const storage = getSafeStorage();
  if (!storage) {
    restoreBucketsMap(prevBuckets);
    restoreQuarantineMap(prevQuarantine);
    readOnlyCacheCorrupted = prevReadOnly;
    topLevelRecoveryNotice = prevTopNotice;
    rawPreservedOnLoad = prevRawOnLoad;
    invalidateSnapshots();
    return { ok: false, error: "ブラウザ保存領域を利用できないため変更を取り消しました。" };
  }

  // Capture exact previous raw string for 3-point rollback
  let prevRaw: string | null;
  try {
    prevRaw = storage.getItem(ELASTIC_STORAGE_KEY);
  } catch {
    restoreBucketsMap(prevBuckets);
    restoreQuarantineMap(prevQuarantine);
    readOnlyCacheCorrupted = prevReadOnly;
    topLevelRecoveryNotice = prevTopNotice;
    rawPreservedOnLoad = prevRawOnLoad;
    invalidateSnapshots();
    return { ok: false, error: "保存領域の読み取りに失敗したため変更を取り消しました。" };
  }

  const serialized = serializePayload();
  const scan = scanStrictJson(serialized, {
    maxBytes: MAX_ELASTIC_STORAGE_BYTES,
    maxNodes: MAX_ELASTIC_STORAGE_NODES,
    maxDepth: MAX_ELASTIC_STORAGE_DEPTH,
  });
  if (!scan.ok) {
    restoreBucketsMap(prevBuckets);
    restoreQuarantineMap(prevQuarantine);
    readOnlyCacheCorrupted = prevReadOnly;
    topLevelRecoveryNotice = prevTopNotice;
    rawPreservedOnLoad = prevRawOnLoad;
    invalidateSnapshots();
    return {
      ok: false,
      error: `合算ストレージ上限を超過したため保存を中止しました（${scan.error ?? "上限超過"}）。`,
    };
  }

  const rollbackStorage = () => {
    try {
      if (prevRaw === null) {
        storage.removeItem(ELASTIC_STORAGE_KEY);
      } else {
        storage.setItem(ELASTIC_STORAGE_KEY, prevRaw);
      }
    } catch {
      // Preserve error safely without throwing
    }
  };

  try {
    storage.setItem(ELASTIC_STORAGE_KEY, serialized);
    const readback = storage.getItem(ELASTIC_STORAGE_KEY);
    if (readback !== serialized) {
      rollbackStorage();
      restoreBucketsMap(prevBuckets);
      restoreQuarantineMap(prevQuarantine);
      readOnlyCacheCorrupted = prevReadOnly;
      topLevelRecoveryNotice = prevTopNotice;
      rawPreservedOnLoad = prevRawOnLoad;
      invalidateSnapshots();
      return {
        ok: false,
        error: "保存結果の読み戻し検証に失敗したため、状態・履歴・保存領域をロールバックしました。",
      };
    }
  } catch {
    if (mode === "clearTopLevel") {
      // Attempt to restore exact original corrupted bytes if overwrite partially happened
      rollbackStorage();
    } else {
      rollbackStorage();
    }
    restoreBucketsMap(prevBuckets);
    restoreQuarantineMap(prevQuarantine);
    readOnlyCacheCorrupted = prevReadOnly;
    topLevelRecoveryNotice = prevTopNotice;
    rawPreservedOnLoad = prevRawOnLoad;
    invalidateSnapshots();
    return {
      ok: false,
      error: "保存領域への書き込みに失敗したため、状態・履歴・保存領域をロールバックしました。",
    };
  }

  rawPreservedOnLoad = serialized;
  notify();
  return { ok: true, error: null };
}

function buildSnapshot(rawScopeKey?: string | ElasticScopeParts | null): ElasticScopeSnapshot {
  hydrateFromStorage();
  const scopeKey = normalizeElasticScopeKey(rawScopeKey);
  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;

  const bucket = getOrCreateBucket(scopeKey);
  const isQuarantined = quarantinedEntries.has(scopeKey);
  const recoveryNotice = readOnlyCacheCorrupted
    ? topLevelRecoveryNotice
    : isQuarantined
      ? `スコープ「${scopeKey}」の保存データが破損していたため隔離しています。通常保存を停止中です。明示的に隔離を解除してください。`
      : null;

  const snap: ElasticScopeSnapshot = {
    scopeKey,
    params: bucket.current,
    canUndo: bucket.past.length > 0,
    canRedo: bucket.future.length > 0,
    historyCount: bucket.past.length,
    quarantined: isQuarantined,
    readOnlyCacheCorrupted,
    recoveryNotice,
  };
  snapshotCache.set(scopeKey, snap);
  return snap;
}

export const elasticWavePitchActions = {
  hydrate(scopeKey?: string | ElasticScopeParts | null): boolean {
    const ok = hydrateFromStorage();
    if (ok && scopeKey !== undefined) {
      getOrCreateBucket(normalizeElasticScopeKey(scopeKey));
    }
    return ok;
  },

  getSnapshot(scopeKey?: string | ElasticScopeParts | null): ElasticScopeSnapshot {
    return buildSnapshot(scopeKey);
  },

  commitParams(
    rawScopeKey: string | ElasticScopeParts | null | undefined,
    nextRaw: ElasticWavePitchParams,
  ): ElasticStoreResult {
    if (!hydrateFromStorage()) {
      return { ok: false, error: "保存領域が利用できないため設定を保存できません。" };
    }
    const scopeKey = normalizeElasticScopeKey(rawScopeKey);
    if (readOnlyCacheCorrupted) {
      return {
        ok: false,
        error:
          "保存データが読取専用保護中のため通常保存できません。先に破損保護を解除してください。",
      };
    }
    if (quarantinedEntries.has(scopeKey)) {
      return {
        ok: false,
        error: `スコープ「${scopeKey}」は隔離中のため通常保存できません。先に隔離を解除してください。`,
      };
    }

    const validated = validateElasticParams(nextRaw, { strictKeys: false });
    if (!validated.ok || !validated.value) {
      return { ok: false, error: validated.error ?? "設定値が不正です。" };
    }

    const prevBuckets = cloneBucketsMap();
    const prevQuarantine = cloneQuarantineMap();
    const prevReadOnly = readOnlyCacheCorrupted;
    const prevTopNotice = topLevelRecoveryNotice;
    const prevRawOnLoad = rawPreservedOnLoad;

    const currentBucket = getOrCreateBucket(scopeKey);
    if (paramsEqual(currentBucket.current, validated.value)) {
      return { ok: true, error: null };
    }

    const nextPast = [...currentBucket.past, cloneElasticParams(currentBucket.current)];
    while (nextPast.length > MAX_ELASTIC_HISTORY) {
      nextPast.shift();
    }
    buckets.set(scopeKey, {
      current: cloneElasticParams(validated.value),
      past: nextPast,
      future: [],
    });

    return persistWithRollback(
      prevBuckets,
      prevQuarantine,
      prevReadOnly,
      prevTopNotice,
      prevRawOnLoad,
      "normal",
    );
  },

  undo(rawScopeKey?: string | ElasticScopeParts | null): ElasticStoreResult {
    if (!hydrateFromStorage()) {
      return { ok: false, error: "保存領域が利用できません。" };
    }
    const scopeKey = normalizeElasticScopeKey(rawScopeKey);
    if (readOnlyCacheCorrupted || quarantinedEntries.has(scopeKey)) {
      return { ok: false, error: "破損保護または隔離中のため元に戻せません。" };
    }
    const bucket = getOrCreateBucket(scopeKey);
    if (bucket.past.length === 0) {
      return { ok: false, error: "これ以上戻せる履歴がありません。" };
    }

    const prevBuckets = cloneBucketsMap();
    const prevQuarantine = cloneQuarantineMap();
    const prevReadOnly = readOnlyCacheCorrupted;
    const prevTopNotice = topLevelRecoveryNotice;
    const prevRawOnLoad = rawPreservedOnLoad;

    const target = bucket.past[bucket.past.length - 1];
    buckets.set(scopeKey, {
      current: cloneElasticParams(target),
      past: bucket.past.slice(0, -1),
      future: [cloneElasticParams(bucket.current), ...bucket.future].slice(0, MAX_ELASTIC_HISTORY),
    });

    return persistWithRollback(
      prevBuckets,
      prevQuarantine,
      prevReadOnly,
      prevTopNotice,
      prevRawOnLoad,
      "normal",
    );
  },

  redo(rawScopeKey?: string | ElasticScopeParts | null): ElasticStoreResult {
    if (!hydrateFromStorage()) {
      return { ok: false, error: "保存領域が利用できません。" };
    }
    const scopeKey = normalizeElasticScopeKey(rawScopeKey);
    if (readOnlyCacheCorrupted || quarantinedEntries.has(scopeKey)) {
      return { ok: false, error: "破損保護または隔離中のためやり直せません。" };
    }
    const bucket = getOrCreateBucket(scopeKey);
    if (bucket.future.length === 0) {
      return { ok: false, error: "やり直せる履歴がありません。" };
    }

    const prevBuckets = cloneBucketsMap();
    const prevQuarantine = cloneQuarantineMap();
    const prevReadOnly = readOnlyCacheCorrupted;
    const prevTopNotice = topLevelRecoveryNotice;
    const prevRawOnLoad = rawPreservedOnLoad;

    const target = bucket.future[0];
    buckets.set(scopeKey, {
      current: cloneElasticParams(target),
      past: [...bucket.past, cloneElasticParams(bucket.current)].slice(-MAX_ELASTIC_HISTORY),
      future: bucket.future.slice(1),
    });

    return persistWithRollback(
      prevBuckets,
      prevQuarantine,
      prevReadOnly,
      prevTopNotice,
      prevRawOnLoad,
      "normal",
    );
  },

  importPack(
    rawScopeKey: string | ElasticScopeParts | null | undefined,
    params: ElasticWavePitchParams,
  ): ElasticStoreResult {
    return this.commitParams(rawScopeKey, params);
  },

  clearScopeQuarantine(rawScopeKey?: string | ElasticScopeParts | null): ElasticStoreResult {
    if (!hydrateFromStorage()) {
      return { ok: false, error: "保存領域が利用できないため隔離を解除できません。" };
    }
    const scopeKey = normalizeElasticScopeKey(rawScopeKey);
    if (!quarantinedEntries.has(scopeKey)) {
      return { ok: true, error: null };
    }

    const prevBuckets = cloneBucketsMap();
    const prevQuarantine = cloneQuarantineMap();
    const prevReadOnly = readOnlyCacheCorrupted;
    const prevTopNotice = topLevelRecoveryNotice;
    const prevRawOnLoad = rawPreservedOnLoad;

    quarantinedEntries.delete(scopeKey);
    buckets.set(scopeKey, {
      current: createDefaultElasticParams(),
      past: [],
      future: [],
    });

    return persistWithRollback(
      prevBuckets,
      prevQuarantine,
      prevReadOnly,
      prevTopNotice,
      prevRawOnLoad,
      "normal",
    );
  },

  clearTopLevelCorruption(rawScopeKey?: string | ElasticScopeParts | null): ElasticStoreResult {
    if (!hydrateFromStorage()) {
      return { ok: false, error: "保存領域が利用できないため破損保護を解除できません。" };
    }
    const scopeKey = normalizeElasticScopeKey(rawScopeKey);
    const prevBuckets = cloneBucketsMap();
    const prevQuarantine = cloneQuarantineMap();
    const prevReadOnly = readOnlyCacheCorrupted;
    const prevTopNotice = topLevelRecoveryNotice;
    const prevRawOnLoad = rawPreservedOnLoad;

    readOnlyCacheCorrupted = false;
    topLevelRecoveryNotice = null;
    quarantinedEntries.clear();
    buckets.clear();
    buckets.set(scopeKey, {
      current: createDefaultElasticParams(),
      past: [],
      future: [],
    });

    return persistWithRollback(
      prevBuckets,
      prevQuarantine,
      prevReadOnly,
      prevTopNotice,
      prevRawOnLoad,
      "clearTopLevel",
    );
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },

  resetForTesting(): void {
    hydrated = false;
    readOnlyCacheCorrupted = false;
    topLevelRecoveryNotice = null;
    rawPreservedOnLoad = null;
    buckets.clear();
    quarantinedEntries.clear();
    snapshotCache.clear();
    listeners.clear();
  },
};

export function useElasticWavePitchState(
  scopeKey?: string | ElasticScopeParts | null,
): ElasticScopeSnapshot {
  const normalized = normalizeElasticScopeKey(scopeKey);
  return useSyncExternalStore(
    (onStoreChange) => elasticWavePitchActions.subscribe(onStoreChange),
    () => buildSnapshot(normalized),
    () => buildSnapshot(normalized),
  );
}

// ---------------------------------------------------------------------------
// Pack JSON Export & Strict Validation
// ---------------------------------------------------------------------------

export function exportElasticPackJson(
  params: ElasticWavePitchParams,
  scopeKey?: string | ElasticScopeParts | null,
): string {
  return JSON.stringify(
    {
      format: ELASTIC_PACK_FORMAT,
      version: ELASTIC_PACK_VERSION,
      simulationNotice: ELASTIC_SIMULATION_LABEL,
      scopeKey: normalizeElasticScopeKey(scopeKey),
      exportedAt: new Date().toISOString(),
      params: cloneElasticParams(params),
    },
    null,
    2,
  );
}

export function validateElasticPackJson(rawJson: string): {
  readonly ok: boolean;
  readonly value?: ElasticWavePitchParams;
  readonly error: string | null;
} {
  const scan = scanStrictJson(rawJson, {
    maxBytes: MAX_ELASTIC_PACK_BYTES,
    maxNodes: MAX_ELASTIC_PACK_NODES,
    maxDepth: MAX_ELASTIC_JSON_DEPTH,
  });
  if (!scan.ok) {
    return { ok: false, error: scan.error ?? "JSON の検証に失敗しました。" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: "JSON の解析に失敗しました。" };
  }
  if (!isPlainRecord(parsed)) {
    return { ok: false, error: "JSON ルートはオブジェクトである必要があります。" };
  }
  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_PACK_KEYS.has(key)) {
      return { ok: false, error: `未知のトップレベル項目「${key}」が含まれています。` };
    }
  }
  if (parsed.format !== ELASTIC_PACK_FORMAT) {
    return { ok: false, error: "対応していない設定パック形式です。" };
  }
  if (parsed.version !== ELASTIC_PACK_VERSION) {
    return { ok: false, error: "対応していない設定パックバージョンです。" };
  }
  if (Object.hasOwn(parsed, "simulationNotice") && typeof parsed.simulationNotice !== "string") {
    return { ok: false, error: "simulationNotice は文字列である必要があります。" };
  }
  if (Object.hasOwn(parsed, "scopeKey") && typeof parsed.scopeKey !== "string") {
    return { ok: false, error: "scopeKey は文字列である必要があります。" };
  }
  if (Object.hasOwn(parsed, "exportedAt") && typeof parsed.exportedAt !== "string") {
    return { ok: false, error: "exportedAt は文字列である必要があります。" };
  }
  const paramRes = validateElasticParams(parsed.params, { strictKeys: true });
  if (!paramRes.ok || !paramRes.value) {
    return { ok: false, error: paramRes.error ?? "設定内容が不正です。" };
  }
  return { ok: true, value: paramRes.value, error: null };
}
