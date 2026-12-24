/**
 * Scoped Persistence Store for Print CMYK Soft-Proof & Preflight Studio (Issue #1351).
 *
 * Security & Integrity Guarantees:
 * - Reversible scope separation by `projectId` (default: "default")
 * - Entry-array envelope serialization so all 6 polluted-like project keys
 *   (__proto__, constructor, prototype, toString, valueOf, hasOwnProperty)
 *   safely save and re-hydrate alongside normal keys without prototype pollution
 * - `Map` + `Object.create(null)` + `Object.hasOwn` everywhere
 * - Prototype-inherited `localStorage` support via `!("localStorage" in globalThis)`
 * - Zero `localStorage.setItem` during hydrate (even on corrupt/quarantined data)
 * - Unhydrated protection on every mutator / undo / redo / reset / import / clear
 * - Strict size/node/depth separation: single-pack 1 MiB / 10k / depth 16
 *   vs aggregate storage 4 MiB / 100k / depth 16
 * - Strict normal vs quarantine entry key separation & duplicate scopeKey rejection
 * - Per-scope quarantine with uncontaminated `__quarantined` marker; sibling scopes untouched
 * - Normal writes/undo/redo/reset/import blocked while quarantined
 * - Full 3-point rollback across all 6 write paths (commit, undo, redo, reset, import, clear),
 *   unconditionally restoring `lastError = prevLastError` and `prevRawCache` on
 *   `clearTopLevelCorruption()` readback mismatch!
 * - Transient `lastError` scoped cleanly and never leaks across project switches
 */

import { useSyncExternalStore } from "react";
import {
  arePrintConfigsEqual,
  clonePrintConfig,
  createDefaultPrintConfig,
  isPollutedKey,
  measureUtf8Bytes,
  PRINT_MAX_DEPTH,
  PRINT_PREFLIGHT_FORMAT,
  PRINT_PREFLIGHT_SCHEMA_VERSION,
  PRINT_STORAGE_MAX_NODES,
  PRINT_STORAGE_MAX_UTF8_BYTES,
  type PrintPreflightConfig,
  scanAndParseStrictJson,
  validatePrintConfigStrict,
} from "./printCmykPreflightEngine";

export const PRINT_PREFLIGHT_STORAGE_KEY = "shitateya.photo.printCmykPreflight.v1";
export const PRINT_PREFLIGHT_HISTORY_LIMIT = 50;

export interface PrintQuarantinedMarker {
  readonly __quarantined: true;
  readonly rawPayload: string;
  readonly reason: string;
}

export interface PrintPreflightBucket {
  readonly config: PrintPreflightConfig;
  readonly undoStack: readonly PrintPreflightConfig[];
  readonly redoStack: readonly PrintPreflightConfig[];
}

export interface PrintPreflightSnapshot {
  readonly scopeKey: string;
  readonly config: PrintPreflightConfig;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly envelopeQuarantined: boolean;
  readonly alertMessage: string | null;
  readonly lastError: string | null;
}

export interface PrintStoreMutationResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly error: string | null;
}

type PersistedScopeEntry = PrintPreflightBucket | PrintQuarantinedMarker;

const DEFAULT_PART = "default";
const DEFAULT_QUARANTINE_REASON =
  "保存データが破損していたため隔離しました。確認操作で隔離を解除すると初期状態へ復旧できます。";
const ENVELOPE_QUARANTINE_REASON =
  "保存領域の全体データが破損していたため保護しています。確認操作で隔離を解除すると初期状態へ復旧できます。";

const ALLOWED_ENVELOPE_KEYS = new Set(["format", "schemaVersion", "entries"]);
const ALLOWED_NORMAL_ENTRY_KEYS = new Set(["config", "undoStack", "redoStack"]);
const ALLOWED_QUARANTINE_ENTRY_KEYS = new Set(["__quarantined", "rawPayload", "reason"]);

export function buildPrintScopeKey(projectId?: string | null): string {
  const safeProject =
    typeof projectId === "string" && projectId.trim().length > 0 ? projectId.trim() : DEFAULT_PART;
  return encodeURIComponent(safeProject);
}

function resolveStorage(injected?: Storage | null): Storage | null {
  if (injected !== undefined) {
    return injected ?? null;
  }
  try {
    // Supports prototype-inherited `localStorage` via `in` operator
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
      return null;
    }
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function makeQuarantineMarker(raw: unknown, reason: string): PrintQuarantinedMarker {
  let rawPayload = "";
  try {
    rawPayload = typeof raw === "string" ? raw : JSON.stringify(raw);
  } catch {
    rawPayload = "[unserializable]";
  }
  return Object.assign(Object.create(null), {
    __quarantined: true as const,
    rawPayload,
    reason,
  }) as PrintQuarantinedMarker;
}

function isQuarantinedMarkerCandidate(v: unknown): v is Record<string, unknown> {
  return isPlainRecord(v) && Object.hasOwn(v, "__quarantined");
}

function isValidQuarantinedMarker(
  v: Record<string, unknown>,
): v is PrintQuarantinedMarker & Record<string, unknown> {
  const keys = Object.keys(v);
  if (keys.some((k) => !ALLOWED_QUARANTINE_ENTRY_KEYS.has(k))) return false;
  return (
    Object.hasOwn(v, "__quarantined") &&
    v.__quarantined === true &&
    Object.hasOwn(v, "rawPayload") &&
    typeof v.rawPayload === "string" &&
    Object.hasOwn(v, "reason") &&
    typeof v.reason === "string"
  );
}

function cloneBucket(bucket: PrintPreflightBucket): PrintPreflightBucket {
  return {
    config: clonePrintConfig(bucket.config),
    undoStack: bucket.undoStack.map(clonePrintConfig),
    redoStack: bucket.redoStack.map(clonePrintConfig),
  };
}

function createDefaultBucket(): PrintPreflightBucket {
  return {
    config: createDefaultPrintConfig(),
    undoStack: [],
    redoStack: [],
  };
}

interface StoreRuntime {
  hydrated: boolean;
  envelopeQuarantined: boolean;
  envelopeQuarantineReason: string | null;
  envelopeCorruptRaw: string | null;
  lastKnownGoodSerialized: string | null;
  lastError: string | null;
  lastErrorScopeKey: string | null;
  buckets: Map<string, PrintPreflightBucket>;
  quarantinedScopes: Map<string, PrintQuarantinedMarker>;
  snapshotCache: Map<string, PrintPreflightSnapshot>;
}

function createEmptyRuntime(): StoreRuntime {
  return {
    hydrated: false,
    envelopeQuarantined: false,
    envelopeQuarantineReason: null,
    envelopeCorruptRaw: null,
    lastKnownGoodSerialized: null,
    lastError: null,
    lastErrorScopeKey: null,
    buckets: new Map(),
    quarantinedScopes: new Map(),
    snapshotCache: new Map(),
  };
}

const defaultRuntime = createEmptyRuntime();
const injectedRuntimes = new WeakMap<Storage, StoreRuntime>();
const listeners = new Set<() => void>();

function getRuntime(storage?: Storage | null): StoreRuntime {
  const resolved = resolveStorage(storage);
  if (!resolved || storage === undefined) {
    return defaultRuntime;
  }
  let rt = injectedRuntimes.get(resolved);
  if (!rt) {
    rt = createEmptyRuntime();
    injectedRuntimes.set(resolved, rt);
  }
  return rt;
}

function clearSnapshotCache(rt: StoreRuntime): void {
  rt.snapshotCache.clear();
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function validateStack(rawStack: unknown): readonly PrintPreflightConfig[] | null {
  if (!Array.isArray(rawStack)) return null;
  if (rawStack.length > PRINT_PREFLIGHT_HISTORY_LIMIT) return null;
  const out: PrintPreflightConfig[] = [];
  for (const item of rawStack) {
    const res = validatePrintConfigStrict(item);
    if (!res.ok) return null;
    out.push(res.config);
  }
  return out;
}

function serializeEnvelope(
  targetBuckets: Map<string, PrintPreflightBucket>,
  targetQuarantined: Map<string, PrintQuarantinedMarker>,
): string {
  const entries: Array<[string, PersistedScopeEntry]> = [];
  for (const [key, bucket] of targetBuckets.entries()) {
    entries.push([
      key,
      {
        config: clonePrintConfig(bucket.config),
        undoStack: bucket.undoStack.map(clonePrintConfig),
        redoStack: bucket.redoStack.map(clonePrintConfig),
      },
    ]);
  }
  for (const [key, marker] of targetQuarantined.entries()) {
    entries.push([
      key,
      {
        __quarantined: true,
        rawPayload: marker.rawPayload,
        reason: marker.reason,
      },
    ]);
  }
  return JSON.stringify({
    format: PRINT_PREFLIGHT_FORMAT,
    schemaVersion: PRINT_PREFLIGHT_SCHEMA_VERSION,
    entries,
  });
}

function writeStorageRaw(
  serialized: string,
  storage?: Storage | null,
): { ok: true } | { ok: false; error: string; didAttemptWrite: boolean } {
  if (measureUtf8Bytes(serialized) > PRINT_STORAGE_MAX_UTF8_BYTES) {
    return {
      ok: false,
      error: `合算保存サイズが上限（${PRINT_STORAGE_MAX_UTF8_BYTES.toLocaleString("en-US")} B）を超えています。`,
      didAttemptWrite: false,
    };
  }
  const resolved = resolveStorage(storage);
  if (!resolved) return { ok: true };
  try {
    resolved.setItem(PRINT_PREFLIGHT_STORAGE_KEY, serialized);
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: "設定の保存に失敗しました（ストレージ容量または権限を確認してください）。",
      didAttemptWrite: true,
    };
  }
}

function removeStorageKeyWithReadback(
  storage?: Storage | null,
): { ok: true } | { ok: false; error: string } {
  const resolved = resolveStorage(storage);
  if (!resolved) return { ok: true };
  try {
    resolved.removeItem(PRINT_PREFLIGHT_STORAGE_KEY);
    // Silent failure detection: read back to confirm deletion
    const readBack = resolved.getItem(PRINT_PREFLIGHT_STORAGE_KEY);
    if (readBack !== null) {
      return { ok: false, error: "保存領域の削除確認に失敗しました。" };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: "保存領域の初期化に失敗しました。" };
  }
}

function restoreStorageBestEffort(prevRaw: string | null, storage?: Storage | null): void {
  const resolved = resolveStorage(storage);
  if (!resolved) return;
  try {
    if (prevRaw === null) {
      resolved.removeItem(PRINT_PREFLIGHT_STORAGE_KEY);
    } else {
      resolved.setItem(PRINT_PREFLIGHT_STORAGE_KEY, prevRaw);
    }
  } catch {
    // Secondary rollback failure absorbed cleanly
  }
}

function markEnvelopeQuarantined(rt: StoreRuntime, raw: string | null): void {
  rt.envelopeQuarantined = true;
  rt.envelopeQuarantineReason = ENVELOPE_QUARANTINE_REASON;
  rt.envelopeCorruptRaw = raw;
  rt.buckets.clear();
  rt.quarantinedScopes.clear();
  clearSnapshotCache(rt);
}

export function hydratePrintPreflightStore(storage?: Storage | null): void {
  const rt = getRuntime(storage);
  if (rt.hydrated) return;
  rt.hydrated = true;
  rt.buckets = new Map();
  rt.quarantinedScopes = new Map();
  rt.envelopeQuarantined = false;
  rt.envelopeQuarantineReason = null;
  rt.envelopeCorruptRaw = null;
  rt.lastKnownGoodSerialized = null;
  rt.lastError = null;
  rt.lastErrorScopeKey = null;
  clearSnapshotCache(rt);

  const resolved = resolveStorage(storage);
  if (!resolved) return;

  let raw: string | null = null;
  try {
    raw = resolved.getItem(PRINT_PREFLIGHT_STORAGE_KEY);
  } catch {
    markEnvelopeQuarantined(rt, null);
    return;
  }
  if (raw === null || raw.length === 0) return;

  const parsedRes = scanAndParseStrictJson(raw, {
    maxUtf8Bytes: PRINT_STORAGE_MAX_UTF8_BYTES,
    maxNodes: PRINT_STORAGE_MAX_NODES,
    maxDepth: PRINT_MAX_DEPTH,
    allowQuarantinedKey: true,
  });
  if (!parsedRes.ok || !isPlainRecord(parsedRes.value)) {
    markEnvelopeQuarantined(rt, raw);
    return;
  }

  const root = parsedRes.value;
  if (
    Object.keys(root).some((k) => !ALLOWED_ENVELOPE_KEYS.has(k)) ||
    !Object.hasOwn(root, "format") ||
    root.format !== PRINT_PREFLIGHT_FORMAT ||
    !Object.hasOwn(root, "schemaVersion") ||
    root.schemaVersion !== PRINT_PREFLIGHT_SCHEMA_VERSION ||
    !Object.hasOwn(root, "entries") ||
    !Array.isArray(root.entries)
  ) {
    markEnvelopeQuarantined(rt, raw);
    return;
  }

  const seenScopeKeys = new Set<string>();
  for (const row of root.entries) {
    if (
      !Array.isArray(row) ||
      row.length !== 2 ||
      typeof row[0] !== "string" ||
      row[0].length === 0
    ) {
      markEnvelopeQuarantined(rt, raw);
      return;
    }
    const scopeKey = row[0];
    if (seenScopeKeys.has(scopeKey)) {
      markEnvelopeQuarantined(rt, raw);
      return;
    }
    seenScopeKeys.add(scopeKey);
    const entry = row[1];
    if (isQuarantinedMarkerCandidate(entry)) {
      if (!isValidQuarantinedMarker(entry)) {
        markEnvelopeQuarantined(rt, raw);
        return;
      }
      rt.quarantinedScopes.set(scopeKey, makeQuarantineMarker(entry.rawPayload, entry.reason));
      continue;
    }
    if (!isPlainRecord(entry)) {
      rt.quarantinedScopes.set(scopeKey, makeQuarantineMarker(entry, DEFAULT_QUARANTINE_REASON));
      continue;
    }
    // Strictly separate allowed keys for normal entries (reject unknown keys or quarantine bleed)
    if (Object.keys(entry).some((k) => !ALLOWED_NORMAL_ENTRY_KEYS.has(k))) {
      rt.quarantinedScopes.set(scopeKey, makeQuarantineMarker(entry, DEFAULT_QUARANTINE_REASON));
      continue;
    }
    const cfgRes = validatePrintConfigStrict(
      Object.hasOwn(entry, "config") ? entry.config : undefined,
    );
    const undoRes = validateStack(Object.hasOwn(entry, "undoStack") ? entry.undoStack : []);
    const redoRes = validateStack(Object.hasOwn(entry, "redoStack") ? entry.redoStack : []);
    if (!cfgRes.ok || !undoRes || !redoRes) {
      rt.quarantinedScopes.set(scopeKey, makeQuarantineMarker(entry, DEFAULT_QUARANTINE_REASON));
      continue;
    }
    rt.buckets.set(scopeKey, {
      config: cfgRes.config,
      undoStack: undoRes,
      redoStack: redoRes,
    });
  }

  // Record raw snapshot in memory only — ZERO localStorage.setItem during hydrate!
  rt.lastKnownGoodSerialized = raw;
}

export function resetPrintPreflightStoreForTest(storage?: Storage | null): void {
  const rt = getRuntime(storage);
  rt.hydrated = false;
  rt.envelopeQuarantined = false;
  rt.envelopeQuarantineReason = null;
  rt.envelopeCorruptRaw = null;
  rt.lastKnownGoodSerialized = null;
  rt.lastError = null;
  rt.lastErrorScopeKey = null;
  rt.buckets = new Map();
  rt.quarantinedScopes = new Map();
  clearSnapshotCache(rt);
  notifyListeners();
}

export function recordPrintTransientError(
  scopeKey: string,
  error: string,
  storage?: Storage | null,
): void {
  hydratePrintPreflightStore(storage);
  const rt = getRuntime(storage);
  rt.lastError = error;
  rt.lastErrorScopeKey = scopeKey;
  clearSnapshotCache(rt);
  notifyListeners();
}

export function clearPrintTransientError(scopeKey: string, storage?: Storage | null): void {
  const rt = getRuntime(storage);
  if (rt.lastError !== null && rt.lastErrorScopeKey === scopeKey) {
    rt.lastError = null;
    rt.lastErrorScopeKey = null;
    clearSnapshotCache(rt);
    notifyListeners();
  }
}

export function getPrintPreflightSnapshot(
  scopeKey: string,
  storage?: Storage | null,
): PrintPreflightSnapshot {
  hydratePrintPreflightStore(storage);
  const rt = getRuntime(storage);
  const cached = rt.snapshotCache.get(scopeKey);
  if (cached) return cached;

  const scopedLastError = rt.lastErrorScopeKey === scopeKey ? rt.lastError : null;

  if (rt.envelopeQuarantined) {
    const snap: PrintPreflightSnapshot = {
      scopeKey,
      config: createDefaultPrintConfig(),
      canUndo: false,
      canRedo: false,
      undoCount: 0,
      redoCount: 0,
      quarantined: true,
      envelopeQuarantined: true,
      alertMessage: rt.envelopeQuarantineReason ?? ENVELOPE_QUARANTINE_REASON,
      lastError: scopedLastError,
    };
    rt.snapshotCache.set(scopeKey, snap);
    return snap;
  }

  const qMarker = rt.quarantinedScopes.get(scopeKey);
  if (qMarker) {
    const snap: PrintPreflightSnapshot = {
      scopeKey,
      config: createDefaultPrintConfig(),
      canUndo: false,
      canRedo: false,
      undoCount: 0,
      redoCount: 0,
      quarantined: true,
      envelopeQuarantined: false,
      alertMessage: qMarker.reason || DEFAULT_QUARANTINE_REASON,
      lastError: scopedLastError,
    };
    rt.snapshotCache.set(scopeKey, snap);
    return snap;
  }

  const bucket = rt.buckets.get(scopeKey) ?? createDefaultBucket();
  const snap: PrintPreflightSnapshot = {
    scopeKey,
    config: clonePrintConfig(bucket.config),
    canUndo: bucket.undoStack.length > 0,
    canRedo: bucket.redoStack.length > 0,
    undoCount: bucket.undoStack.length,
    redoCount: bucket.redoStack.length,
    quarantined: false,
    envelopeQuarantined: false,
    alertMessage: null,
    lastError: scopedLastError,
  };
  rt.snapshotCache.set(scopeKey, snap);
  return snap;
}

export function subscribePrintPreflightStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePrintPreflightSnapshot(
  scopeKey: string,
  storage?: Storage | null,
): PrintPreflightSnapshot {
  return useSyncExternalStore(
    subscribePrintPreflightStore,
    () => getPrintPreflightSnapshot(scopeKey, storage),
    () => getPrintPreflightSnapshot(scopeKey, storage),
  );
}

/**
 * Full 3-point rollback helper:
 * - Restores buckets / undo & redo stacks, raw storage payload cache, AND `lastError = prevLastError`
 *   unconditionally on write failure.
 */
function commitWithRollback(
  rt: StoreRuntime,
  scopeKey: string,
  nextBucket: PrintPreflightBucket,
  storage?: Storage | null,
): PrintStoreMutationResult {
  const existing = rt.buckets.get(scopeKey);
  const prevBucket = existing ? cloneBucket(existing) : undefined;
  const prevRaw = rt.lastKnownGoodSerialized;
  const prevLastError = rt.lastError;
  const prevLastErrorScopeKey = rt.lastErrorScopeKey;

  rt.buckets.set(scopeKey, nextBucket);
  const serialized = serializeEnvelope(rt.buckets, rt.quarantinedScopes);
  const writeRes = writeStorageRaw(serialized, storage);
  if (!writeRes.ok) {
    if (prevBucket) {
      rt.buckets.set(scopeKey, prevBucket);
    } else {
      rt.buckets.delete(scopeKey);
    }
    rt.lastKnownGoodSerialized = prevRaw;
    rt.lastError = prevLastError;
    rt.lastErrorScopeKey = prevLastErrorScopeKey;
    if (writeRes.didAttemptWrite) {
      restoreStorageBestEffort(prevRaw, storage);
    }
    clearSnapshotCache(rt);
    notifyListeners();
    return { ok: false, changed: false, error: writeRes.error };
  }

  rt.lastKnownGoodSerialized = serialized;
  rt.lastError = null;
  rt.lastErrorScopeKey = null;
  clearSnapshotCache(rt);
  notifyListeners();
  return { ok: true, changed: true, error: null };
}

function guardWritable(
  rt: StoreRuntime,
  scopeKey: string,
  actionLabel: string,
): PrintStoreMutationResult | null {
  if (typeof scopeKey !== "string" || scopeKey.length === 0) {
    return { ok: false, changed: false, error: "不正なスコープキーです。" };
  }
  if (rt.envelopeQuarantined || rt.quarantinedScopes.has(scopeKey)) {
    const error = `隔離中のため${actionLabel}できません。明示的に隔離を解除してください。`;
    rt.lastError = error;
    rt.lastErrorScopeKey = scopeKey;
    clearSnapshotCache(rt);
    notifyListeners();
    return {
      ok: false,
      changed: false,
      error,
    };
  }
  return null;
}

// Write path 1: Normal commit
export function commitPrintConfig(
  scopeKey: string,
  nextConfig: PrintPreflightConfig,
  storage?: Storage | null,
): PrintStoreMutationResult {
  hydratePrintPreflightStore(storage);
  const rt = getRuntime(storage);
  const blocked = guardWritable(rt, scopeKey, "変更");
  if (blocked) return blocked;

  const validated = validatePrintConfigStrict(nextConfig);
  if (!validated.ok) return { ok: false, changed: false, error: validated.error };

  const current = rt.buckets.get(scopeKey) ?? createDefaultBucket();
  if (arePrintConfigsEqual(current.config, validated.config)) {
    return { ok: true, changed: false, error: null };
  }

  const undoStack = [...current.undoStack, clonePrintConfig(current.config)];
  if (undoStack.length > PRINT_PREFLIGHT_HISTORY_LIMIT) {
    undoStack.splice(0, undoStack.length - PRINT_PREFLIGHT_HISTORY_LIMIT);
  }
  return commitWithRollback(
    rt,
    scopeKey,
    {
      config: clonePrintConfig(validated.config),
      undoStack,
      redoStack: [],
    },
    storage,
  );
}

// Write path 2: Undo
export function undoPrintConfig(
  scopeKey: string,
  storage?: Storage | null,
): PrintStoreMutationResult {
  hydratePrintPreflightStore(storage);
  const rt = getRuntime(storage);
  const blocked = guardWritable(rt, scopeKey, "元に戻す操作");
  if (blocked) return blocked;

  const current = rt.buckets.get(scopeKey);
  if (!current || current.undoStack.length === 0) {
    return { ok: true, changed: false, error: null };
  }
  const nextUndo = [...current.undoStack];
  const target = nextUndo.pop();
  if (!target) return { ok: true, changed: false, error: null };
  const nextRedo = [...current.redoStack, clonePrintConfig(current.config)];
  if (nextRedo.length > PRINT_PREFLIGHT_HISTORY_LIMIT) {
    nextRedo.splice(0, nextRedo.length - PRINT_PREFLIGHT_HISTORY_LIMIT);
  }
  return commitWithRollback(
    rt,
    scopeKey,
    { config: clonePrintConfig(target), undoStack: nextUndo, redoStack: nextRedo },
    storage,
  );
}

// Write path 3: Redo
export function redoPrintConfig(
  scopeKey: string,
  storage?: Storage | null,
): PrintStoreMutationResult {
  hydratePrintPreflightStore(storage);
  const rt = getRuntime(storage);
  const blocked = guardWritable(rt, scopeKey, "やり直す操作");
  if (blocked) return blocked;

  const current = rt.buckets.get(scopeKey);
  if (!current || current.redoStack.length === 0) {
    return { ok: true, changed: false, error: null };
  }
  const nextRedo = [...current.redoStack];
  const target = nextRedo.pop();
  if (!target) return { ok: true, changed: false, error: null };
  const nextUndo = [...current.undoStack, clonePrintConfig(current.config)];
  if (nextUndo.length > PRINT_PREFLIGHT_HISTORY_LIMIT) {
    nextUndo.splice(0, nextUndo.length - PRINT_PREFLIGHT_HISTORY_LIMIT);
  }
  return commitWithRollback(
    rt,
    scopeKey,
    { config: clonePrintConfig(target), undoStack: nextUndo, redoStack: nextRedo },
    storage,
  );
}

// Write path 4: Reset / reinitialize to default config
export function resetPrintConfig(
  scopeKey: string,
  storage?: Storage | null,
): PrintStoreMutationResult {
  return commitPrintConfig(scopeKey, createDefaultPrintConfig(), storage);
}

// Write path 5: Import validated JSON config (records history & supports rollback)
export function importPrintConfig(
  scopeKey: string,
  importedConfig: PrintPreflightConfig,
  storage?: Storage | null,
): PrintStoreMutationResult {
  return commitPrintConfig(scopeKey, importedConfig, storage);
}

// Write path 6: Clear top-level envelope corruption or single-scope quarantine
export function clearTopLevelCorruption(
  scopeKey: string,
  storage?: Storage | null,
): PrintStoreMutationResult {
  hydratePrintPreflightStore(storage);
  const rt = getRuntime(storage);

  if (rt.envelopeQuarantined) {
    const prevBuckets = new Map(Array.from(rt.buckets.entries(), ([k, v]) => [k, cloneBucket(v)]));
    const prevQuarantined = new Map(rt.quarantinedScopes.entries());
    const prevEnvQuarantined = rt.envelopeQuarantined;
    const prevEnvReason = rt.envelopeQuarantineReason;
    const prevEnvRaw = rt.envelopeCorruptRaw;
    const prevRawCache = rt.lastKnownGoodSerialized;
    const prevLastError = rt.lastError;
    const prevLastErrorScopeKey = rt.lastErrorScopeKey;

    rt.envelopeQuarantined = false;
    rt.envelopeQuarantineReason = null;
    rt.envelopeCorruptRaw = null;
    rt.buckets = new Map();
    rt.quarantinedScopes = new Map();

    const removeRes = removeStorageKeyWithReadback(storage);
    if (!removeRes.ok) {
      // Full 3-point rollback including prevRawCache and prevLastError
      rt.envelopeQuarantined = prevEnvQuarantined;
      rt.envelopeQuarantineReason = prevEnvReason;
      rt.envelopeCorruptRaw = prevEnvRaw;
      rt.buckets = prevBuckets;
      rt.quarantinedScopes = prevQuarantined;
      rt.lastKnownGoodSerialized = prevRawCache;
      rt.lastError = prevLastError;
      rt.lastErrorScopeKey = prevLastErrorScopeKey;
      restoreStorageBestEffort(prevEnvRaw ?? prevRawCache, storage);
      clearSnapshotCache(rt);
      notifyListeners();
      return { ok: false, changed: false, error: removeRes.error };
    }

    rt.lastKnownGoodSerialized = null;
    rt.lastError = null;
    rt.lastErrorScopeKey = null;
    clearSnapshotCache(rt);
    notifyListeners();
    return { ok: true, changed: true, error: null };
  }

  const prevMarker = rt.quarantinedScopes.get(scopeKey);
  if (!prevMarker) {
    return { ok: true, changed: false, error: null };
  }
  const prevRawCache = rt.lastKnownGoodSerialized;
  const prevLastError = rt.lastError;
  const prevLastErrorScopeKey = rt.lastErrorScopeKey;

  rt.quarantinedScopes.delete(scopeKey);
  rt.buckets.set(scopeKey, createDefaultBucket());
  const serialized = serializeEnvelope(rt.buckets, rt.quarantinedScopes);
  const writeRes = writeStorageRaw(serialized, storage);
  if (!writeRes.ok) {
    rt.quarantinedScopes.set(scopeKey, prevMarker);
    rt.buckets.delete(scopeKey);
    rt.lastKnownGoodSerialized = prevRawCache;
    rt.lastError = prevLastError;
    rt.lastErrorScopeKey = prevLastErrorScopeKey;
    if (writeRes.didAttemptWrite) {
      restoreStorageBestEffort(prevRawCache, storage);
    }
    clearSnapshotCache(rt);
    notifyListeners();
    return { ok: false, changed: false, error: writeRes.error };
  }

  rt.lastKnownGoodSerialized = serialized;
  rt.lastError = null;
  rt.lastErrorScopeKey = null;
  clearSnapshotCache(rt);
  notifyListeners();
  return { ok: true, changed: true, error: null };
}

export function isPollutedScopeKeyRef(scopeKey: string): boolean {
  return isPollutedKey(scopeKey);
}
