/**
 * Scope-isolated localStorage persistence store for 3D Spatial Surround Panner (Issue #1358).
 *
 * Security & durability contracts:
 * - Reversible scopeKey encoding (`k=` / `p=` / `t=` with `encodeURIComponent` and `|`).
 * - Prototype-inherited `localStorage` compatible (`!("localStorage" in globalThis)` check).
 * - Unhydrated / SSR / `SecurityError` safety (never flips `hydrated = true` when storage unavailable).
 * - Read-only hydration: ZERO `setItem` / `removeItem` calls on SPATIAL_PANNER_STORAGE_KEY during load.
 * - Entry-array JSON serialization round-trips ALL 6 polluted keys as scopeKey STRING values safely.
 * - Separate limits: single pack 1 MiB / 10,000 nodes / depth 16 vs combined storage 4 MiB / 100,000 nodes / depth 16.
 * - Per-scope quarantine isolation + preservation across sibling saves + blocked writes while quarantined.
 * - Full 3-point rollback (memory + 50-step Undo/Redo history + storage + lastError + corruptedRawCache)
 *   on EVERY write path including `clearTopLevelCorruption()` silent readback mismatch.
 */

import { useSyncExternalStore } from "react";
import {
  areSpatialConfigsEqual,
  cloneSpatialConfig,
  createDefaultSpatialConfig,
  importSpatialPackJson,
  SPATIAL_MAX_STORAGE_BYTES,
  SPATIAL_MAX_STORAGE_DEPTH,
  SPATIAL_MAX_STORAGE_NODES,
  SPATIAL_PRESETS,
  type SpatialPannerConfig,
  type SpatialPresetId,
  scanStrictJson,
  utf8ByteLength,
  validateSpatialConfig,
} from "./spatialSurroundPannerEngine";

export const SPATIAL_PANNER_STORAGE_KEY = "shitateya.timeline.spatialSurroundPanner.v1";
export const SPATIAL_PANNER_STORAGE_VERSION = 1;
export const SPATIAL_PANNER_MAX_HISTORY = 50;

export interface SpatialScopeParts {
  readonly scopeKey?: string;
  readonly projectId?: string;
  readonly trackId?: string;
}

interface QuarantinedScope {
  readonly raw: unknown;
  readonly reason: string;
}

interface ScopeBucket {
  config: SpatialPannerConfig;
  updatedAt: string;
  undoStack: SpatialPannerConfig[];
  redoStack: SpatialPannerConfig[];
  quarantined: QuarantinedScope | null;
}

export interface SpatialStoreSnapshot {
  readonly scopeKey: string;
  readonly config: SpatialPannerConfig;
  readonly updatedAt: string;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly quarantineReason: string | null;
  readonly storageCorrupted: boolean;
  readonly lastError: string | null;
}

export interface SpatialActionResult {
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

export function normalizeSpatialScopeKey(input?: string | SpatialScopeParts | null): string {
  if (typeof input === "string") {
    const trimmed = input.trim();
    return trimmed.length > 0 ? trimmed.slice(0, 256) : "__default__";
  }
  if (!input) return "__default__";
  if (typeof input.scopeKey === "string" && input.scopeKey.trim().length > 0) {
    return `k=${encodeURIComponent(input.scopeKey.trim().slice(0, 200))}`;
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
let snapshotCache = new Map<string, SpatialStoreSnapshot>();
const listeners = new Set<() => void>();

function createEmptyBucket(): ScopeBucket {
  return {
    config: createDefaultSpatialConfig(),
    updatedAt: DEFAULT_UPDATED_AT,
    undoStack: [],
    redoStack: [],
    quarantined: null,
  };
}

function cloneBucket(src: ScopeBucket): ScopeBucket {
  return {
    config: cloneSpatialConfig(src.config),
    updatedAt: src.updatedAt,
    undoStack: src.undoStack.map(cloneSpatialConfig),
    redoStack: src.redoStack.map(cloneSpatialConfig),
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

function emit(): void {
  snapshotCache = new Map();
  for (const listener of listeners) {
    listener();
  }
}

function readRawFromStorage(storage: Storage): { ok: true; raw: string | null } | { ok: false } {
  try {
    const raw = storage.getItem(SPATIAL_PANNER_STORAGE_KEY);
    return { ok: true, raw: typeof raw === "string" ? raw : null };
  } catch {
    return { ok: false };
  }
}

/**
 * Entry-array serialization: safely round-trips ALL 6 polluted keys as scopeKey STRING values
 * without emitting forbidden JSON object property names.
 */
function serializeBuckets(src: Map<string, ScopeBucket>): string {
  const scopes: Array<{
    readonly scopeKey: string;
    readonly config: SpatialPannerConfig;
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
        config: cloneSpatialConfig(bucket.config),
        updatedAt: bucket.updatedAt,
      });
    }
  }

  const envelope = Object.create(null) as Record<string, unknown>;
  envelope.version = SPATIAL_PANNER_STORAGE_VERSION;
  envelope.scopes = scopes;
  envelope.quarantined = quarantined;
  return JSON.stringify(envelope);
}

/**
 * Read-only hydration from localStorage. ZERO `setItem` / `removeItem` calls.
 */
function hydrateFromStorage(): void {
  if (hydrated) return;
  const storage = resolveStorage();
  if (!storage) return;

  const read = readRawFromStorage(storage);
  if (!read.ok) return;

  hydrated = true;
  buckets = new Map();
  storageCorrupted = false;
  corruptedRawCache = null;
  lastError = null;

  if (read.raw === null) return;

  const scanned = scanStrictJson(read.raw, {
    maxBytes: SPATIAL_MAX_STORAGE_BYTES,
    maxNodes: SPATIAL_MAX_STORAGE_NODES,
    maxDepth: SPATIAL_MAX_STORAGE_DEPTH,
  });
  if (!scanned.ok || !isPlainObject(scanned.value)) {
    storageCorrupted = true;
    corruptedRawCache = read.raw;
    lastError = scanned.ok
      ? "保存領域の形式が不正なため保護ロック中です。明示解除を実行してください。"
      : `保存領域が破損しています（${scanned.error}）。明示解除を実行してください。`;
    return;
  }

  const env = scanned.value;
  for (const k of Object.keys(env)) {
    if (!ALLOWED_ENVELOPE_KEYS.has(k)) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      lastError = `保存領域に未知のエンベロープキー「${k}」が検出されたため保護ロック中です。`;
      return;
    }
  }

  if (
    env.version !== SPATIAL_PANNER_STORAGE_VERSION ||
    !Array.isArray(env.scopes) ||
    !Array.isArray(env.quarantined)
  ) {
    storageCorrupted = true;
    corruptedRawCache = read.raw;
    lastError = "保存領域のバージョンまたは構造が一致しないため保護ロック中です。";
    return;
  }

  const nextBuckets = new Map<string, ScopeBucket>();
  const seenKeys = new Set<string>();

  for (const entry of env.scopes) {
    if (!isPlainObject(entry)) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      lastError = "保存領域のスコープ要素が不正なため保護ロック中です。";
      return;
    }
    for (const k of Object.keys(entry)) {
      if (!ALLOWED_SCOPE_ENTRY_KEYS.has(k)) {
        storageCorrupted = true;
        corruptedRawCache = read.raw;
        lastError = `保存領域に未知のスコープキー「${k}」が検出されたため保護ロック中です。`;
        return;
      }
    }
    const scopeKey = entry.scopeKey;
    const updatedAt = entry.updatedAt;
    if (typeof scopeKey !== "string" || scopeKey.length === 0 || scopeKey.length > 256) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      lastError = "保存領域のスコープ識別子が不正なため保護ロック中です。";
      return;
    }
    if (seenKeys.has(scopeKey)) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      lastError = "保存領域に重複スコープ識別子が検出されたため保護ロック中です。";
      return;
    }
    if (typeof updatedAt !== "string" || updatedAt.length === 0) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      lastError = "保存領域の更新日時が不正なため保護ロック中です。";
      return;
    }
    if (!Object.hasOwn(entry, "config")) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      lastError = "保存領域のスコープ設定本体が欠落しているため保護ロック中です。";
      return;
    }
    seenKeys.add(scopeKey);

    const validated = validateSpatialConfig(entry.config);
    if (!validated.ok) {
      nextBuckets.set(scopeKey, {
        config: createDefaultSpatialConfig(),
        updatedAt,
        undoStack: [],
        redoStack: [],
        quarantined: {
          raw: entry.config,
          reason: validated.error,
        },
      });
    } else {
      nextBuckets.set(scopeKey, {
        config: validated.value,
        updatedAt,
        undoStack: [],
        redoStack: [],
        quarantined: null,
      });
    }
  }

  for (const qEntry of env.quarantined) {
    if (!isPlainObject(qEntry)) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      lastError = "保存領域の隔離要素が不正なため保護ロック中です。";
      return;
    }
    for (const k of Object.keys(qEntry)) {
      if (!ALLOWED_QUARANTINE_ENTRY_KEYS.has(k)) {
        storageCorrupted = true;
        corruptedRawCache = read.raw;
        lastError = `保存領域に未知の隔離キー「${k}」が検出されたため保護ロック中です。`;
        return;
      }
    }
    const scopeKey = qEntry.scopeKey;
    const reason = qEntry.reason;
    if (
      typeof scopeKey !== "string" ||
      scopeKey.length === 0 ||
      scopeKey.length > 256 ||
      typeof reason !== "string" ||
      reason.length === 0 ||
      !Object.hasOwn(qEntry, "raw")
    ) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      lastError = "保存領域の隔離データ形式が不正なため保護ロック中です。";
      return;
    }
    if (seenKeys.has(scopeKey)) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      lastError = "保存領域に通常・隔離の重複スコープ識別子が検出されたため保護ロック中です。";
      return;
    }
    seenKeys.add(scopeKey);
    nextBuckets.set(scopeKey, {
      config: createDefaultSpatialConfig(),
      updatedAt: DEFAULT_UPDATED_AT,
      undoStack: [],
      redoStack: [],
      quarantined: {
        raw: qEntry.raw,
        reason,
      },
    });
  }

  buckets = nextBuckets;
}

/**
 * Persists nextBuckets with strict pre-write validation and FULL 3-point rollback
 * (memory + Undo/Redo history + storage + `lastError` + `corruptedRawCache`).
 */
function persistWithThreePointRollback(
  nextBuckets: Map<string, ScopeBucket>,
  prevBuckets: Map<string, ScopeBucket>,
  prevCorrupted: boolean,
  prevCorruptedRaw: string | null,
  prevLastError: string | null,
  isClearCorruption = false,
): SpatialActionResult {
  const storage = resolveStorage();
  if (!storage) {
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    corruptedRawCache = prevCorruptedRaw;
    lastError = prevLastError;
    emit();
    return { ok: false, error: "保存領域が利用できないため変更を巻き戻しました。" };
  }

  const prevRead = readRawFromStorage(storage);
  if (!prevRead.ok) {
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    corruptedRawCache = prevCorruptedRaw;
    lastError = prevLastError;
    emit();
    return { ok: false, error: "保存領域の事前読込に失敗したため変更を巻き戻しました。" };
  }

  let serialized: string;
  try {
    serialized = serializeBuckets(nextBuckets);
  } catch {
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    corruptedRawCache = prevCorruptedRaw;
    lastError = prevLastError;
    emit();
    return { ok: false, error: "保存データの直列化に失敗したため変更を巻き戻しました。" };
  }

  if (utf8ByteLength(serialized) > SPATIAL_MAX_STORAGE_BYTES) {
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    corruptedRawCache = prevCorruptedRaw;
    lastError = prevLastError;
    emit();
    return {
      ok: false,
      error: "保存データ合計サイズが上限（4 MiB）を超えるため変更を巻き戻しました。",
    };
  }

  const preScan = scanStrictJson(serialized, {
    maxBytes: SPATIAL_MAX_STORAGE_BYTES,
    maxNodes: SPATIAL_MAX_STORAGE_NODES,
    maxDepth: SPATIAL_MAX_STORAGE_DEPTH,
  });
  if (!preScan.ok) {
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    corruptedRawCache = prevCorruptedRaw;
    lastError = prevLastError;
    emit();
    return {
      ok: false,
      error: `保存前検証に失敗したため変更を巻き戻しました（${preScan.error}）。`,
    };
  }

  const restorePreviousStorage = (): boolean => {
    try {
      const targetRaw = prevRead.raw !== null ? prevRead.raw : prevCorruptedRaw;
      if (targetRaw !== null) {
        storage.setItem(SPATIAL_PANNER_STORAGE_KEY, targetRaw);
      } else if (typeof storage.removeItem === "function") {
        storage.removeItem(SPATIAL_PANNER_STORAGE_KEY);
      }
      const verify = readRawFromStorage(storage);
      return verify.ok && verify.raw === targetRaw;
    } catch {
      return false;
    }
  };

  try {
    if (isClearCorruption && nextBuckets.size === 0 && typeof storage.removeItem === "function") {
      storage.removeItem(SPATIAL_PANNER_STORAGE_KEY);
      const readBackRemove = readRawFromStorage(storage);
      if (!readBackRemove.ok || readBackRemove.raw !== null) {
        const restored = restorePreviousStorage();
        buckets = prevBuckets;
        storageCorrupted = prevCorrupted;
        corruptedRawCache = prevCorruptedRaw;
        lastError = prevLastError;
        emit();
        return {
          ok: false,
          error: restored
            ? "破損解除後の読み戻し検証に失敗したため、破損状態・履歴・保存領域を巻き戻しました。"
            : "破損解除と元データの復元に失敗しました。破損保護状態を維持しています。",
        };
      }
    } else {
      storage.setItem(SPATIAL_PANNER_STORAGE_KEY, serialized);
      const readBack = readRawFromStorage(storage);
      if (!readBack.ok || readBack.raw !== serialized) {
        const restored = restorePreviousStorage();
        buckets = prevBuckets;
        storageCorrupted = prevCorrupted;
        corruptedRawCache = prevCorruptedRaw;
        lastError = prevLastError;
        emit();
        return {
          ok: false,
          error: restored
            ? "保存後の読み戻し検証に失敗したため、メモリ・履歴・保存領域の 3 点を巻き戻しました。"
            : "読み戻し検証と元データの復元に失敗しました。",
        };
      }
    }
  } catch {
    const restored = restorePreviousStorage();
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    corruptedRawCache = prevCorruptedRaw;
    lastError = prevLastError;
    emit();
    return {
      ok: false,
      error: restored
        ? "保存に失敗したため、メモリ・履歴・保存領域を直前状態へ巻き戻しました。"
        : "保存および元データの復元に失敗しました。",
    };
  }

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

export function getSpatialSnapshot(
  rawScope?: string | SpatialScopeParts | null,
): SpatialStoreSnapshot {
  hydrateFromStorage();
  const scopeKey = normalizeSpatialScopeKey(rawScope);
  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;

  const bucket = buckets.get(scopeKey) ?? createEmptyBucket();
  const snap: SpatialStoreSnapshot = {
    scopeKey,
    config: cloneSpatialConfig(bucket.config),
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

export function useSpatialSurroundPanner(
  rawScope?: string | SpatialScopeParts | null,
): SpatialStoreSnapshot {
  const scopeKey = normalizeSpatialScopeKey(rawScope);
  return useSyncExternalStore(
    subscribe,
    () => getSpatialSnapshot(scopeKey),
    () => getSpatialSnapshot(scopeKey),
  );
}

function commitConfig(
  rawScope: string | SpatialScopeParts | null | undefined,
  candidate: SpatialPannerConfig,
  recordUndo = true,
): SpatialActionResult {
  hydrateFromStorage();
  const scopeKey = normalizeSpatialScopeKey(rawScope);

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

  const validated = validateSpatialConfig(candidate);
  if (!validated.ok) return validated;

  const currentCfg = existing?.config ?? createDefaultSpatialConfig();
  if (areSpatialConfigsEqual(currentCfg, validated.value)) {
    return { ok: true };
  }

  const prevBuckets = cloneBucketsMap(buckets);
  const nextBuckets = cloneBucketsMap(buckets);
  const bucket = getOrCreateBucket(nextBuckets, scopeKey);

  if (recordUndo) {
    bucket.undoStack = [
      ...bucket.undoStack.slice(-(SPATIAL_PANNER_MAX_HISTORY - 1)),
      cloneSpatialConfig(bucket.config),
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

export const spatialSurroundPannerActions = {
  commitConfig,

  applyPreset(
    rawScope: string | SpatialScopeParts | null | undefined,
    presetId: SpatialPresetId,
  ): SpatialActionResult {
    const preset = SPATIAL_PRESETS.find((p) => p.id === presetId);
    if (!preset) return { ok: false, error: "指定された音響見本が見つかりません。" };
    return commitConfig(rawScope, cloneSpatialConfig(preset.config), true);
  },

  undo(rawScope: string | SpatialScopeParts | null | undefined): SpatialActionResult {
    hydrateFromStorage();
    const scopeKey = normalizeSpatialScopeKey(rawScope);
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
      ...bucket.redoStack.slice(-(SPATIAL_PANNER_MAX_HISTORY - 1)),
      cloneSpatialConfig(bucket.config),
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

  redo(rawScope: string | SpatialScopeParts | null | undefined): SpatialActionResult {
    hydrateFromStorage();
    const scopeKey = normalizeSpatialScopeKey(rawScope);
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
      ...bucket.undoStack.slice(-(SPATIAL_PANNER_MAX_HISTORY - 1)),
      cloneSpatialConfig(bucket.config),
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

  resetScope(rawScope: string | SpatialScopeParts | null | undefined): SpatialActionResult {
    return commitConfig(rawScope, createDefaultSpatialConfig(), true);
  },

  importPackJson(
    rawScope: string | SpatialScopeParts | null | undefined,
    rawJson: string,
  ): SpatialActionResult {
    const parsed = importSpatialPackJson(rawJson);
    if (!parsed.ok) return parsed;
    return commitConfig(rawScope, parsed.value, true);
  },

  clearScopeQuarantine(
    rawScope: string | SpatialScopeParts | null | undefined,
  ): SpatialActionResult {
    hydrateFromStorage();
    const scopeKey = normalizeSpatialScopeKey(rawScope);
    if (storageCorrupted) {
      return {
        ok: false,
        error: "保存領域全体が破損しています。先に全体破損解除を実行してください。",
      };
    }
    const existing = buckets.get(scopeKey);
    if (!existing?.quarantined) return { ok: true };

    const prevBuckets = cloneBucketsMap(buckets);
    const nextBuckets = cloneBucketsMap(buckets);
    const bucket = getOrCreateBucket(nextBuckets, scopeKey);
    bucket.quarantined = null;
    bucket.config = createDefaultSpatialConfig();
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

  clearTopLevelCorruption(): SpatialActionResult {
    hydrateFromStorage();
    const prevBuckets = cloneBucketsMap(buckets);
    const prevCorrupted = storageCorrupted;
    const prevCorruptedRaw = corruptedRawCache;
    const prevLastError = lastError;
    const nextBuckets = new Map<string, ScopeBucket>();
    return persistWithThreePointRollback(
      nextBuckets,
      prevBuckets,
      prevCorrupted,
      prevCorruptedRaw,
      prevLastError,
      true,
    );
  },

  resetForTesting(clearStorage = true): void {
    if (clearStorage) {
      const storage = resolveStorage();
      if (storage && typeof storage.removeItem === "function") {
        try {
          storage.removeItem(SPATIAL_PANNER_STORAGE_KEY);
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
