/**
 * Scope-isolated localStorage persistence store for 4-band Multiband Dynamics & M/S Imager (Issue #1339).
 *
 * Security & durability contracts:
 * - Reversible `scopeKey` encoding (`encodeURIComponent` with `|` separator, default `"__default__"`).
 * - Prototype-inherited `localStorage` compatible (`!("localStorage" in globalThis)` check).
 * - Unhydrated / SSR / `SecurityError` safety (never flips `hydrated = true` when storage unavailable).
 * - Read-only hydration: ZERO `setItem` / `removeItem` calls during initial load or render,
 *   even when stored data is corrupted or contains quarantined scopes.
 * - Entry-array JSON serialization round-trips ALL 6 polluted keys
 *   (`__proto__`, `constructor`, `prototype`, `toString`, `hasOwnProperty`, `valueOf`) safely.
 * - Strict separation: single pack 1 MiB / 10,000 nodes / depth 16 vs combined storage 4 MiB / 100,000 nodes / depth 16.
 * - Per-scope quarantine isolation + preservation across sibling saves + blocked writes while quarantined.
 * - Full 3-point rollback (memory + 50-step Undo/Redo history + storage) on EVERY write path.
 */

import { useSyncExternalStore } from "react";
import {
  areMultibandConfigsEqual,
  cloneMultibandConfig,
  createDefaultMultibandConfig,
  importMultibandPackJson,
  MBD_MAX_STORAGE_BYTES,
  MBD_MAX_STORAGE_DEPTH,
  MBD_MAX_STORAGE_NODES,
  MBD_PRESETS,
  type MultibandDynamicsConfig,
  type MultibandPresetId,
  scanStrictJson,
  utf8ByteLength,
  validateMultibandConfig,
} from "./multibandDynamicsEngine";

export const MBD_STORAGE_KEY = "shitateya.audio.multibandDynamics.v1";
export const MBD_STORAGE_VERSION = 1;
export const MBD_MAX_HISTORY = 50;

export interface MultibandScopeParts {
  readonly scopeKey?: string;
  readonly projectId?: string;
  readonly trackId?: string;
}

interface QuarantinedScope {
  readonly raw: unknown;
  readonly reason: string;
}

interface ScopeBucket {
  config: MultibandDynamicsConfig;
  updatedAt: string;
  undoStack: MultibandDynamicsConfig[];
  redoStack: MultibandDynamicsConfig[];
  quarantined: QuarantinedScope | null;
}

export interface MultibandStoreSnapshot {
  readonly scopeKey: string;
  readonly config: MultibandDynamicsConfig;
  readonly updatedAt: string;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly quarantineReason: string | null;
  readonly storageCorrupted: boolean;
  readonly lastError: string | null;
}

export interface MultibandActionResult {
  readonly ok: boolean;
  readonly error?: string;
}

const DEFAULT_UPDATED_AT = "2026-12-24T00:00:00.000Z";
const ALLOWED_ENVELOPE_KEYS = new Set(["version", "scopes", "quarantined"]);
const ALLOWED_SCOPE_ENTRY_KEYS = new Set(["scopeKey", "config", "updatedAt"]);
const ALLOWED_QUARANTINE_ENTRY_KEYS = new Set(["scopeKey", "raw", "reason"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function normalizeMultibandScopeKey(input?: string | MultibandScopeParts | null): string {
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
  return parts.length > 0 ? parts.join("|") : "__default__";
}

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

let hydrated = false;
let storageCorrupted = false;
let corruptedRawCache: string | null = null;
let lastError: string | null = null;
let buckets = new Map<string, ScopeBucket>();
let snapshotCache = new Map<string, MultibandStoreSnapshot>();
const listeners = new Set<() => void>();

function createEmptyBucket(): ScopeBucket {
  return {
    config: createDefaultMultibandConfig(),
    updatedAt: DEFAULT_UPDATED_AT,
    undoStack: [],
    redoStack: [],
    quarantined: null,
  };
}

function cloneBucket(src: ScopeBucket): ScopeBucket {
  return {
    config: cloneMultibandConfig(src.config),
    updatedAt: src.updatedAt,
    undoStack: src.undoStack.map(cloneMultibandConfig),
    redoStack: src.redoStack.map(cloneMultibandConfig),
    quarantined: src.quarantined
      ? { raw: src.quarantined.raw, reason: src.quarantined.reason }
      : null,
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
}

function emit(): void {
  clearCaches();
  for (const listener of listeners) {
    listener();
  }
}

function readRawFromStorage(storage: Storage): { ok: true; raw: string | null } | { ok: false } {
  try {
    const raw = storage.getItem(MBD_STORAGE_KEY);
    return { ok: true, raw: typeof raw === "string" ? raw : null };
  } catch {
    return { ok: false };
  }
}

/**
 * Entry-array serialization: safely round-trips ALL 6 polluted keys without emitting
 * forbidden keys (`__proto__`, `constructor`, `prototype`, etc.) as JSON object property names.
 */
function serializeBuckets(src: Map<string, ScopeBucket>): string {
  const scopes: Array<{
    readonly scopeKey: string;
    readonly config: MultibandDynamicsConfig;
    readonly updatedAt: string;
  }> = [];
  const quarantined: Array<{
    readonly scopeKey: string;
    readonly raw: unknown;
    readonly reason: string;
  }> = [];

  for (const [scopeKey, bucket] of src.entries()) {
    if (bucket.quarantined) {
      quarantined.push({
        scopeKey,
        raw: bucket.quarantined.raw,
        reason: bucket.quarantined.reason,
      });
    } else {
      scopes.push({
        scopeKey,
        config: cloneMultibandConfig(bucket.config),
        updatedAt: bucket.updatedAt,
      });
    }
  }
  return JSON.stringify({
    version: MBD_STORAGE_VERSION,
    scopes,
    quarantined,
  });
}

function hydrateFromStorage(): void {
  if (hydrated) return;
  const storage = resolveStorage();
  if (!storage) return; // Do NOT flip hydrated = true when storage unavailable / SecurityError

  const read = readRawFromStorage(storage);
  if (!read.ok) return; // Keep unhydrated on read failure

  hydrated = true;

  if (read.raw === null || read.raw.length === 0) {
    storageCorrupted = false;
    corruptedRawCache = null;
    lastError = null;
    buckets = new Map();
    clearCaches();
    return;
  }

  const scan = scanStrictJson(read.raw, {
    maxBytes: MBD_MAX_STORAGE_BYTES,
    maxNodes: MBD_MAX_STORAGE_NODES,
    maxDepth: MBD_MAX_STORAGE_DEPTH,
  });
  if (!scan.ok || !isPlainObject(scan.value)) {
    storageCorrupted = true;
    corruptedRawCache = read.raw;
    buckets = new Map();
    lastError = `保存データが破損しているため読取専用で保護しています（${scan.error ?? "形式不正"}）。明示的に解除するまで通常保存を停止します。`;
    clearCaches();
    return;
  }

  const root = scan.value;
  for (const k of Object.keys(root)) {
    if (!ALLOWED_ENVELOPE_KEYS.has(k)) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      buckets = new Map();
      lastError = `未知の保存領域項目「${k}」を検出したため読取専用で保護しています。`;
      clearCaches();
      return;
    }
  }

  if (
    root.version !== MBD_STORAGE_VERSION ||
    !Array.isArray(root.scopes) ||
    !Array.isArray(root.quarantined)
  ) {
    storageCorrupted = true;
    corruptedRawCache = read.raw;
    buckets = new Map();
    lastError = "保存領域のエンベロープ形式が不正なため読取専用で保護しています。";
    clearCaches();
    return;
  }

  const nextBuckets = new Map<string, ScopeBucket>();
  const seenKeys = new Set<string>();

  for (const entry of root.scopes) {
    if (
      !isPlainObject(entry) ||
      typeof entry.scopeKey !== "string" ||
      entry.scopeKey.length === 0
    ) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      buckets = new Map();
      lastError = "保存領域のスコープ配列に不正な要素が含まれています。";
      clearCaches();
      return;
    }
    for (const ek of Object.keys(entry)) {
      if (!ALLOWED_SCOPE_ENTRY_KEYS.has(ek)) {
        storageCorrupted = true;
        corruptedRawCache = read.raw;
        buckets = new Map();
        lastError = `スコープ要素に未知の項目「${ek}」が含まれています。`;
        clearCaches();
        return;
      }
    }
    if (seenKeys.has(entry.scopeKey)) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      buckets = new Map();
      lastError = `重複するスコープ「${entry.scopeKey}」を検出したため保護しています。`;
      clearCaches();
      return;
    }
    seenKeys.add(entry.scopeKey);

    const validated = validateMultibandConfig(entry.config);
    const updatedAt = typeof entry.updatedAt === "string" ? entry.updatedAt : DEFAULT_UPDATED_AT;
    if (validated.ok && validated.value) {
      nextBuckets.set(entry.scopeKey, {
        config: validated.value,
        updatedAt,
        undoStack: [],
        redoStack: [],
        quarantined: null,
      });
    } else {
      // Read-only quarantine in memory (ZERO setItem calls during hydration!)
      nextBuckets.set(entry.scopeKey, {
        config: createDefaultMultibandConfig(),
        updatedAt,
        undoStack: [],
        redoStack: [],
        quarantined: {
          raw: Object.hasOwn(entry, "config") ? entry.config : null,
          reason: validated.error ?? "スコープ設定が破損しています。",
        },
      });
    }
  }

  for (const q of root.quarantined) {
    if (
      !isPlainObject(q) ||
      typeof q.scopeKey !== "string" ||
      q.scopeKey.length === 0 ||
      typeof q.reason !== "string"
    ) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      buckets = new Map();
      lastError = "隔離領域エントリの形式が破損しています。元データは保持しています。";
      clearCaches();
      return;
    }
    for (const qk of Object.keys(q)) {
      if (!ALLOWED_QUARANTINE_ENTRY_KEYS.has(qk)) {
        storageCorrupted = true;
        corruptedRawCache = read.raw;
        buckets = new Map();
        lastError = `隔離エントリに未知の項目「${qk}」が含まれています。`;
        clearCaches();
        return;
      }
    }
    if (seenKeys.has(q.scopeKey)) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      buckets = new Map();
      lastError = `重複する隔離スコープ「${q.scopeKey}」を検出したため保護しています。`;
      clearCaches();
      return;
    }
    seenKeys.add(q.scopeKey);
    nextBuckets.set(q.scopeKey, {
      config: createDefaultMultibandConfig(),
      updatedAt: DEFAULT_UPDATED_AT,
      undoStack: [],
      redoStack: [],
      quarantined: {
        raw: Object.hasOwn(q, "raw") ? q.raw : null,
        reason: q.reason,
      },
    });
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
): MultibandActionResult {
  const storage = resolveStorage();
  if (!storage) {
    buckets = nextBuckets;
    storageCorrupted = false;
    corruptedRawCache = null;
    lastError = null;
    emit();
    return { ok: true };
  }

  const prevRead = readRawFromStorage(storage);
  if (!prevRead.ok) {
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

  if (utf8ByteLength(serialized) > MBD_MAX_STORAGE_BYTES) {
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    corruptedRawCache = prevCorruptedRaw;
    lastError = "保存データ合計サイズが上限（4 MiB）を超えるため、変更を巻き戻しました。";
    emit();
    return { ok: false, error: lastError };
  }

  const preScan = scanStrictJson(serialized, {
    maxBytes: MBD_MAX_STORAGE_BYTES,
    maxNodes: MBD_MAX_STORAGE_NODES,
    maxDepth: MBD_MAX_STORAGE_DEPTH,
  });
  if (!preScan.ok) {
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    corruptedRawCache = prevCorruptedRaw;
    lastError = `保存前検証に失敗したため変更を巻き戻しました（${preScan.error ?? "制限超過"}）。`;
    emit();
    return { ok: false, error: lastError };
  }

  const rollbackStorage = (): boolean => {
    try {
      if (prevRead.raw !== null) {
        storage.setItem(MBD_STORAGE_KEY, prevRead.raw);
      } else if (typeof storage.removeItem === "function") {
        storage.removeItem(MBD_STORAGE_KEY);
      }
      const verify = readRawFromStorage(storage);
      return verify.ok && verify.raw === prevRead.raw;
    } catch {
      return false;
    }
  };

  try {
    storage.setItem(MBD_STORAGE_KEY, serialized);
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

  const readBack = readRawFromStorage(storage);
  if (!readBack.ok || readBack.raw !== serialized) {
    const restored = rollbackStorage();
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    corruptedRawCache = prevCorruptedRaw;
    lastError = restored
      ? "保存後の読み戻し検証に失敗したため、3 点を直前状態へ巻き戻しました。"
      : "読み戻し検証と元データの復元に失敗しました。";
    emit();
    return { ok: false, error: lastError };
  }

  void prevError;
  buckets = nextBuckets;
  storageCorrupted = false;
  corruptedRawCache = null;
  lastError = null;
  emit();
  return { ok: true };
}

function getOrCreateBucket(map: Map<string, ScopeBucket>, scopeKey: string): ScopeBucket {
  const existing = map.get(scopeKey);
  if (existing) return existing;
  const created = createEmptyBucket();
  map.set(scopeKey, created);
  return created;
}

export function getMultibandSnapshot(
  rawScope?: string | MultibandScopeParts | null,
): MultibandStoreSnapshot {
  hydrateFromStorage();
  const scopeKey = normalizeMultibandScopeKey(rawScope);
  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;

  const bucket = buckets.get(scopeKey) ?? createEmptyBucket();
  const snap: MultibandStoreSnapshot = {
    scopeKey,
    config: cloneMultibandConfig(bucket.config),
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

export function useMultibandDynamics(
  rawScope?: string | MultibandScopeParts | null,
): MultibandStoreSnapshot {
  const scopeKey = normalizeMultibandScopeKey(rawScope);
  return useSyncExternalStore(
    subscribe,
    () => getMultibandSnapshot(scopeKey),
    () => getMultibandSnapshot(scopeKey),
  );
}

function commitConfig(
  rawScope: string | MultibandScopeParts | null | undefined,
  candidate: MultibandDynamicsConfig,
  recordUndo = true,
): MultibandActionResult {
  hydrateFromStorage();
  const scopeKey = normalizeMultibandScopeKey(rawScope);

  if (storageCorrupted) {
    return {
      ok: false,
      error:
        "保存領域が破損しているため通常書き込みをブロックしています。先に解除を実行してください。",
    };
  }
  const existing = buckets.get(scopeKey);
  if (existing?.quarantined) {
    return {
      ok: false,
      error:
        "このスコープは隔離中のため通常保存をブロックしています。先に隔離解除を実行してください。",
    };
  }

  const validated = validateMultibandConfig(candidate);
  if (!validated.ok || !validated.value) {
    return { ok: false, error: validated.error ?? "設定検証に失敗しました。" };
  }

  const currentCfg = existing?.config ?? createDefaultMultibandConfig();
  if (areMultibandConfigsEqual(currentCfg, validated.value)) {
    return { ok: true };
  }

  const prevBuckets = cloneBucketsMap(buckets);
  const nextBuckets = cloneBucketsMap(buckets);
  const bucket = getOrCreateBucket(nextBuckets, scopeKey);

  if (recordUndo) {
    bucket.undoStack = [
      ...bucket.undoStack.slice(-(MBD_MAX_HISTORY - 1)),
      cloneMultibandConfig(bucket.config),
    ];
    bucket.redoStack = [];
  }
  bucket.config = validated.value;
  bucket.updatedAt = new Date().toISOString();

  return persistWithThreePointRollback(
    nextBuckets,
    prevBuckets,
    storageCorrupted,
    corruptedRawCache,
    lastError,
  );
}

export const multibandDynamicsActions = {
  commitConfig,

  applyPreset(
    rawScope: string | MultibandScopeParts | null | undefined,
    presetId: MultibandPresetId,
  ): MultibandActionResult {
    const preset = MBD_PRESETS.find((p) => p.id === presetId);
    if (!preset) return { ok: false, error: "指定された仕上げ見本が見つかりません。" };
    return commitConfig(rawScope, cloneMultibandConfig(preset.config), true);
  },

  undo(rawScope: string | MultibandScopeParts | null | undefined): MultibandActionResult {
    hydrateFromStorage();
    const scopeKey = normalizeMultibandScopeKey(rawScope);
    if (storageCorrupted) {
      return { ok: false, error: "保存領域破損中は元に戻す操作を実行できません。" };
    }
    const existing = buckets.get(scopeKey);
    if (!existing || existing.quarantined || existing.undoStack.length === 0) {
      return { ok: false, error: "元に戻せる履歴がありません。" };
    }
    const prevBuckets = cloneBucketsMap(buckets);
    const nextBuckets = cloneBucketsMap(buckets);
    const bucket = getOrCreateBucket(nextBuckets, scopeKey);
    const popped = bucket.undoStack.pop();
    if (!popped) return { ok: false, error: "元に戻せる履歴がありません。" };
    bucket.redoStack = [
      ...bucket.redoStack.slice(-(MBD_MAX_HISTORY - 1)),
      cloneMultibandConfig(bucket.config),
    ];
    bucket.config = popped;
    bucket.updatedAt = new Date().toISOString();

    return persistWithThreePointRollback(
      nextBuckets,
      prevBuckets,
      storageCorrupted,
      corruptedRawCache,
      lastError,
    );
  },

  redo(rawScope: string | MultibandScopeParts | null | undefined): MultibandActionResult {
    hydrateFromStorage();
    const scopeKey = normalizeMultibandScopeKey(rawScope);
    if (storageCorrupted) {
      return { ok: false, error: "保存領域破損中はやり直し操作を実行できません。" };
    }
    const existing = buckets.get(scopeKey);
    if (!existing || existing.quarantined || existing.redoStack.length === 0) {
      return { ok: false, error: "やり直せる履歴がありません。" };
    }
    const prevBuckets = cloneBucketsMap(buckets);
    const nextBuckets = cloneBucketsMap(buckets);
    const bucket = getOrCreateBucket(nextBuckets, scopeKey);
    const popped = bucket.redoStack.pop();
    if (!popped) return { ok: false, error: "やり直せる履歴がありません。" };
    bucket.undoStack = [
      ...bucket.undoStack.slice(-(MBD_MAX_HISTORY - 1)),
      cloneMultibandConfig(bucket.config),
    ];
    bucket.config = popped;
    bucket.updatedAt = new Date().toISOString();

    return persistWithThreePointRollback(
      nextBuckets,
      prevBuckets,
      storageCorrupted,
      corruptedRawCache,
      lastError,
    );
  },

  resetScope(rawScope: string | MultibandScopeParts | null | undefined): MultibandActionResult {
    return commitConfig(rawScope, createDefaultMultibandConfig(), true);
  },

  importPackJson(
    rawScope: string | MultibandScopeParts | null | undefined,
    rawJson: string,
  ): MultibandActionResult {
    const parsed = importMultibandPackJson(rawJson);
    if (!parsed.ok || !parsed.value) {
      return { ok: false, error: parsed.error ?? "設定パックの検証に失敗しました。" };
    }
    return commitConfig(rawScope, parsed.value, true);
  },

  clearScopeQuarantine(
    rawScope: string | MultibandScopeParts | null | undefined,
  ): MultibandActionResult {
    hydrateFromStorage();
    const scopeKey = normalizeMultibandScopeKey(rawScope);
    if (storageCorrupted) {
      return {
        ok: false,
        error: "保存領域全体が破損しています。先に全体破損解除を実行してください。",
      };
    }
    const existing = buckets.get(scopeKey);
    if (!existing?.quarantined) {
      return { ok: true };
    }
    const prevBuckets = cloneBucketsMap(buckets);
    const nextBuckets = cloneBucketsMap(buckets);
    const bucket = getOrCreateBucket(nextBuckets, scopeKey);
    bucket.quarantined = null;
    bucket.config = createDefaultMultibandConfig();
    bucket.undoStack = [];
    bucket.redoStack = [];
    bucket.updatedAt = new Date().toISOString();

    return persistWithThreePointRollback(
      nextBuckets,
      prevBuckets,
      storageCorrupted,
      corruptedRawCache,
      lastError,
    );
  },

  clearTopLevelCorruption(): MultibandActionResult {
    hydrateFromStorage();
    const prevBuckets = cloneBucketsMap(buckets);
    const prevCorrupted = storageCorrupted;
    const prevCorruptedRaw = corruptedRawCache;
    const prevError = lastError;
    const nextBuckets = new Map<string, ScopeBucket>();
    return persistWithThreePointRollback(
      nextBuckets,
      prevBuckets,
      prevCorrupted,
      prevCorruptedRaw,
      prevError,
    );
  },

  resetForTesting(clearStorage = true): void {
    if (clearStorage) {
      const storage = resolveStorage();
      if (storage && typeof storage.removeItem === "function") {
        try {
          storage.removeItem(MBD_STORAGE_KEY);
        } catch {}
      }
    }
    hydrated = false;
    storageCorrupted = false;
    corruptedRawCache = null;
    lastError = null;
    buckets = new Map();
    emit();
  },
};
