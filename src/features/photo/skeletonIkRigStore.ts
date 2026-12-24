/**
 * Scoped Persistence Store for 2D Skeleton IK Rigging Studio (Issue #1333).
 *
 * Security & Integrity Guarantees:
 * - Scope separation by normalized `projectId` (default: "default")
 * - Entry-array envelope serialization so all 6 polluted-like project keys
 *   (__proto__, constructor, prototype, toString, valueOf, hasOwnProperty)
 *   safely save and re-hydrate alongside normal keys without prototype pollution
 * - `Map` + `Object.create(null)` + `Object.hasOwn` everywhere
 * - Zero `localStorage.setItem` during hydrate (even on corrupt/quarantined data)
 * - Unhydrated protection on every mutator / undo / redo / clear
 * - Strict size/node/depth separation: single-pack 1 MiB / 10k / depth 16
 *   vs aggregate storage 4 MiB / 100k / depth 16
 * - Per-scope quarantine with uncontaminated `__quarantined` marker; sibling scopes untouched
 * - Normal writes/undo/redo blocked while quarantined
 * - 3-point rollback (storage + memory + undo/redo stacks) on every write path
 * - Top-level envelope clear failure rolls back all 3 points, preserving initial raw payload
 */

import { useSyncExternalStore } from "react";
import {
  areIkConfigsEqual,
  cloneIkRigConfig,
  createDefaultIkRigConfig,
  IK_MAX_DEPTH,
  IK_RIG_FORMAT,
  IK_RIG_SCHEMA_VERSION,
  IK_STORAGE_MAX_NODES,
  IK_STORAGE_MAX_UTF8_BYTES,
  type IkRigConfig,
  isPollutedKey,
  measureUtf8Bytes,
  scanAndParseStrictJson,
  validateIkConfigStrict,
} from "./skeletonIkRigEngine";

export const IK_RIG_STORAGE_KEY = "shitateya.photo.skeletonIkRig.v1";
export const IK_RIG_HISTORY_LIMIT = 50;

export interface IkQuarantinedMarker {
  readonly __quarantined: true;
  readonly rawPayload: string;
  readonly reason: string;
}

export interface IkRigBucket {
  readonly config: IkRigConfig;
  readonly undoStack: readonly IkRigConfig[];
  readonly redoStack: readonly IkRigConfig[];
}

export interface IkRigSnapshot {
  readonly scopeKey: string;
  readonly config: IkRigConfig;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly alertMessage: string | null;
}

export interface IkStoreMutationResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly error: string | null;
}

type PersistedScopeEntry = IkRigBucket | IkQuarantinedMarker;

const DEFAULT_PART = "default";
const DEFAULT_QUARANTINE_REASON =
  "保存データが破損していたため隔離しました。確認操作で隔離を解除すると初期状態へ復旧できます。";
const ENVELOPE_QUARANTINE_REASON =
  "保存領域の全体データが破損していたため保護しています。確認操作で隔離を解除すると初期状態へ復旧できます。";

export function buildIkScopeKey(projectId?: string | null): string {
  const safeProject =
    typeof projectId === "string" && projectId.trim().length > 0 ? projectId.trim() : DEFAULT_PART;
  return encodeURIComponent(safeProject);
}

function getStorage(): Storage | null {
  try {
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

function makeQuarantineMarker(raw: unknown, reason: string): IkQuarantinedMarker {
  let rawPayload = "";
  try {
    rawPayload = typeof raw === "string" ? raw : JSON.stringify(raw);
  } catch {
    rawPayload = "[unserializable]";
  }
  const marker: IkQuarantinedMarker = Object.assign(Object.create(null), {
    __quarantined: true as const,
    rawPayload,
    reason,
  });
  return marker;
}

function isQuarantinedMarker(v: unknown): v is IkQuarantinedMarker {
  return (
    isPlainRecord(v) &&
    Object.hasOwn(v, "__quarantined") &&
    v.__quarantined === true &&
    Object.hasOwn(v, "rawPayload") &&
    typeof v.rawPayload === "string" &&
    Object.hasOwn(v, "reason") &&
    typeof v.reason === "string"
  );
}

function cloneBucket(bucket: IkRigBucket): IkRigBucket {
  return {
    config: cloneIkRigConfig(bucket.config),
    undoStack: bucket.undoStack.map(cloneIkRigConfig),
    redoStack: bucket.redoStack.map(cloneIkRigConfig),
  };
}

function createDefaultBucket(): IkRigBucket {
  return {
    config: createDefaultIkRigConfig(),
    undoStack: [],
    redoStack: [],
  };
}

let hydrated = false;
let envelopeQuarantined = false;
let envelopeQuarantineReason: string | null = null;
let envelopeCorruptRaw: string | null = null;
let lastKnownGoodSerialized: string | null = null;
let buckets = new Map<string, IkRigBucket>();
let quarantinedScopes = new Map<string, IkQuarantinedMarker>();
const snapshotCache = new Map<string, IkRigSnapshot>();
const listeners = new Set<() => void>();

function clearSnapshotCache(): void {
  snapshotCache.clear();
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function validateStack(rawStack: unknown): readonly IkRigConfig[] | null {
  if (!Array.isArray(rawStack)) return null;
  if (rawStack.length > IK_RIG_HISTORY_LIMIT) return null;
  const out: IkRigConfig[] = [];
  for (const item of rawStack) {
    const res = validateIkConfigStrict(item);
    if (!res.ok) return null;
    out.push(res.config);
  }
  return out;
}

/**
 * Serialize scopes as an entry array `[[scopeKey, entry], ...]` instead of an object map,
 * guaranteeing that polluted-like scope keys (__proto__, constructor, prototype, toString,
 * valueOf, hasOwnProperty) survive JSON serialization and strict re-hydration cleanly.
 */
function serializeEnvelope(
  targetBuckets: Map<string, IkRigBucket>,
  targetQuarantined: Map<string, IkQuarantinedMarker>,
): string {
  const entries: Array<[string, PersistedScopeEntry]> = [];
  for (const [key, bucket] of targetBuckets.entries()) {
    entries.push([
      key,
      {
        config: cloneIkRigConfig(bucket.config),
        undoStack: bucket.undoStack.map(cloneIkRigConfig),
        redoStack: bucket.redoStack.map(cloneIkRigConfig),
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
    format: IK_RIG_FORMAT,
    schemaVersion: IK_RIG_SCHEMA_VERSION,
    entries,
  });
}

function writeStorageRaw(serialized: string): { ok: true } | { ok: false; error: string } {
  if (measureUtf8Bytes(serialized) > IK_STORAGE_MAX_UTF8_BYTES) {
    return {
      ok: false,
      error: `合算保存サイズが上限（${IK_STORAGE_MAX_UTF8_BYTES.toLocaleString("en-US")} B）を超えています。`,
    };
  }
  const storage = getStorage();
  if (!storage) return { ok: true };
  try {
    storage.setItem(IK_RIG_STORAGE_KEY, serialized);
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: "設定の保存に失敗しました（ストレージ容量または権限を確認してください）。",
    };
  }
}

function removeStorageKey(): { ok: true } | { ok: false; error: string } {
  const storage = getStorage();
  if (!storage) return { ok: true };
  try {
    storage.removeItem(IK_RIG_STORAGE_KEY);
    return { ok: true };
  } catch {
    return { ok: false, error: "保存領域の初期化に失敗しました。" };
  }
}

function restoreStorageBestEffort(prevRaw: string | null): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (prevRaw === null) {
      storage.removeItem(IK_RIG_STORAGE_KEY);
    } else {
      storage.setItem(IK_RIG_STORAGE_KEY, prevRaw);
    }
  } catch {
    // Secondary rollback failure absorbed without throwing
  }
}

function markEnvelopeQuarantined(raw: string | null): void {
  envelopeQuarantined = true;
  envelopeQuarantineReason = ENVELOPE_QUARANTINE_REASON;
  envelopeCorruptRaw = raw;
  buckets.clear();
  quarantinedScopes.clear();
}

export function hydrateIkRigStoreFromStorage(): void {
  if (hydrated) return;
  hydrated = true;
  buckets = new Map();
  quarantinedScopes = new Map();
  envelopeQuarantined = false;
  envelopeQuarantineReason = null;
  envelopeCorruptRaw = null;
  lastKnownGoodSerialized = null;
  clearSnapshotCache();

  const storage = getStorage();
  if (!storage) return;

  let raw: string | null = null;
  try {
    raw = storage.getItem(IK_RIG_STORAGE_KEY);
  } catch {
    markEnvelopeQuarantined(null);
    return;
  }
  if (raw === null || raw.length === 0) return;

  const parsedRes = scanAndParseStrictJson(raw, {
    maxUtf8Bytes: IK_STORAGE_MAX_UTF8_BYTES,
    maxNodes: IK_STORAGE_MAX_NODES,
    maxDepth: IK_MAX_DEPTH,
    allowQuarantinedKey: true,
  });
  if (!parsedRes.ok || !isPlainRecord(parsedRes.value)) {
    markEnvelopeQuarantined(raw);
    return;
  }

  const ALLOWED_ENVELOPE_KEYS = new Set(["format", "schemaVersion", "entries"]);
  const ALLOWED_QUARANTINE_KEYS = new Set(["__quarantined", "rawPayload", "reason"]);
  const root = parsedRes.value;
  if (
    Object.keys(root).some((k) => !ALLOWED_ENVELOPE_KEYS.has(k)) ||
    !Object.hasOwn(root, "format") ||
    root.format !== IK_RIG_FORMAT ||
    !Object.hasOwn(root, "schemaVersion") ||
    root.schemaVersion !== IK_RIG_SCHEMA_VERSION ||
    !Object.hasOwn(root, "entries") ||
    !Array.isArray(root.entries)
  ) {
    markEnvelopeQuarantined(raw);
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
      markEnvelopeQuarantined(raw);
      return;
    }
    const scopeKey = row[0];
    if (seenScopeKeys.has(scopeKey)) {
      markEnvelopeQuarantined(raw);
      return;
    }
    seenScopeKeys.add(scopeKey);
    const entry = row[1];
    if (isQuarantinedMarker(entry)) {
      if (Object.keys(entry).some((k) => !ALLOWED_QUARANTINE_KEYS.has(k))) {
        markEnvelopeQuarantined(raw);
        return;
      }
      quarantinedScopes.set(scopeKey, makeQuarantineMarker(entry.rawPayload, entry.reason));
      continue;
    }
    if (!isPlainRecord(entry)) {
      quarantinedScopes.set(scopeKey, makeQuarantineMarker(entry, DEFAULT_QUARANTINE_REASON));
      continue;
    }
    const cfgRes = validateIkConfigStrict(
      Object.hasOwn(entry, "config") ? entry.config : undefined,
    );
    const undoRes = validateStack(Object.hasOwn(entry, "undoStack") ? entry.undoStack : []);
    const redoRes = validateStack(Object.hasOwn(entry, "redoStack") ? entry.redoStack : []);
    if (!cfgRes.ok || !undoRes || !redoRes) {
      quarantinedScopes.set(scopeKey, makeQuarantineMarker(entry, DEFAULT_QUARANTINE_REASON));
      continue;
    }
    buckets.set(scopeKey, {
      config: cfgRes.config,
      undoStack: undoRes,
      redoStack: redoRes,
    });
  }

  // Record raw snapshot in memory only — ZERO localStorage.setItem during hydrate!
  lastKnownGoodSerialized = raw;
}

export function resetIkRigStoreForTest(): void {
  hydrated = false;
  envelopeQuarantined = false;
  envelopeQuarantineReason = null;
  envelopeCorruptRaw = null;
  lastKnownGoodSerialized = null;
  buckets = new Map();
  quarantinedScopes = new Map();
  clearSnapshotCache();
  notifyListeners();
}

export function getIkRigSnapshot(scopeKey: string): IkRigSnapshot {
  hydrateIkRigStoreFromStorage();
  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;

  if (envelopeQuarantined) {
    const snap: IkRigSnapshot = {
      scopeKey,
      config: createDefaultIkRigConfig(),
      canUndo: false,
      canRedo: false,
      undoCount: 0,
      redoCount: 0,
      quarantined: true,
      alertMessage: envelopeQuarantineReason ?? ENVELOPE_QUARANTINE_REASON,
    };
    snapshotCache.set(scopeKey, snap);
    return snap;
  }

  const qMarker = quarantinedScopes.get(scopeKey);
  if (qMarker) {
    const snap: IkRigSnapshot = {
      scopeKey,
      config: createDefaultIkRigConfig(),
      canUndo: false,
      canRedo: false,
      undoCount: 0,
      redoCount: 0,
      quarantined: true,
      alertMessage: qMarker.reason || DEFAULT_QUARANTINE_REASON,
    };
    snapshotCache.set(scopeKey, snap);
    return snap;
  }

  const bucket = buckets.get(scopeKey) ?? createDefaultBucket();
  const snap: IkRigSnapshot = {
    scopeKey,
    config: cloneIkRigConfig(bucket.config),
    canUndo: bucket.undoStack.length > 0,
    canRedo: bucket.redoStack.length > 0,
    undoCount: bucket.undoStack.length,
    redoCount: bucket.redoStack.length,
    quarantined: false,
    alertMessage: null,
  };
  snapshotCache.set(scopeKey, snap);
  return snap;
}

export function subscribeIkRigStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useIkRigSnapshot(scopeKey: string): IkRigSnapshot {
  return useSyncExternalStore(
    subscribeIkRigStore,
    () => getIkRigSnapshot(scopeKey),
    () => getIkRigSnapshot(scopeKey),
  );
}

function commitWithRollback(scopeKey: string, nextBucket: IkRigBucket): IkStoreMutationResult {
  const existing = buckets.get(scopeKey);
  const prevBucket = existing ? cloneBucket(existing) : undefined;
  const prevRaw = lastKnownGoodSerialized;

  buckets.set(scopeKey, nextBucket);
  const serialized = serializeEnvelope(buckets, quarantinedScopes);
  const writeRes = writeStorageRaw(serialized);
  if (!writeRes.ok) {
    // 3-point rollback: memory + undo/redo stacks + storage
    if (prevBucket) {
      buckets.set(scopeKey, prevBucket);
    } else {
      buckets.delete(scopeKey);
    }
    restoreStorageBestEffort(prevRaw);
    clearSnapshotCache();
    notifyListeners();
    return { ok: false, changed: false, error: writeRes.error };
  }

  lastKnownGoodSerialized = serialized;
  clearSnapshotCache();
  notifyListeners();
  return { ok: true, changed: true, error: null };
}

export function commitIkRigConfig(
  scopeKey: string,
  nextConfig: IkRigConfig,
): IkStoreMutationResult {
  hydrateIkRigStoreFromStorage();
  if (typeof scopeKey !== "string" || scopeKey.length === 0) {
    return { ok: false, changed: false, error: "不正なスコープキーです。" };
  }
  if (envelopeQuarantined || quarantinedScopes.has(scopeKey)) {
    return {
      ok: false,
      changed: false,
      error: "隔離中のため変更できません。明示的に隔離を解除してください。",
    };
  }
  const validated = validateIkConfigStrict(nextConfig);
  if (!validated.ok) {
    return { ok: false, changed: false, error: validated.error };
  }

  const current = buckets.get(scopeKey) ?? createDefaultBucket();
  if (areIkConfigsEqual(current.config, validated.config)) {
    return { ok: true, changed: false, error: null };
  }

  const undoStack = [...current.undoStack, cloneIkRigConfig(current.config)];
  if (undoStack.length > IK_RIG_HISTORY_LIMIT) {
    undoStack.splice(0, undoStack.length - IK_RIG_HISTORY_LIMIT);
  }
  const nextBucket: IkRigBucket = {
    config: cloneIkRigConfig(validated.config),
    undoStack,
    redoStack: [],
  };
  return commitWithRollback(scopeKey, nextBucket);
}

export function undoIkRig(scopeKey: string): IkStoreMutationResult {
  hydrateIkRigStoreFromStorage();
  if (envelopeQuarantined || quarantinedScopes.has(scopeKey)) {
    return {
      ok: false,
      changed: false,
      error: "隔離中のため元に戻せません。明示的に隔離を解除してください。",
    };
  }
  const current = buckets.get(scopeKey);
  if (!current || current.undoStack.length === 0) {
    return { ok: true, changed: false, error: null };
  }
  const nextUndo = [...current.undoStack];
  const target = nextUndo.pop();
  if (!target) {
    return { ok: true, changed: false, error: null };
  }
  const nextRedo = [...current.redoStack, cloneIkRigConfig(current.config)];
  if (nextRedo.length > IK_RIG_HISTORY_LIMIT) {
    nextRedo.splice(0, nextRedo.length - IK_RIG_HISTORY_LIMIT);
  }
  return commitWithRollback(scopeKey, {
    config: cloneIkRigConfig(target),
    undoStack: nextUndo,
    redoStack: nextRedo,
  });
}

export function redoIkRig(scopeKey: string): IkStoreMutationResult {
  hydrateIkRigStoreFromStorage();
  if (envelopeQuarantined || quarantinedScopes.has(scopeKey)) {
    return {
      ok: false,
      changed: false,
      error: "隔離中のためやり直せません。明示的に隔離を解除してください。",
    };
  }
  const current = buckets.get(scopeKey);
  if (!current || current.redoStack.length === 0) {
    return { ok: true, changed: false, error: null };
  }
  const nextRedo = [...current.redoStack];
  const target = nextRedo.pop();
  if (!target) {
    return { ok: true, changed: false, error: null };
  }
  const nextUndo = [...current.undoStack, cloneIkRigConfig(current.config)];
  if (nextUndo.length > IK_RIG_HISTORY_LIMIT) {
    nextUndo.splice(0, nextUndo.length - IK_RIG_HISTORY_LIMIT);
  }
  return commitWithRollback(scopeKey, {
    config: cloneIkRigConfig(target),
    undoStack: nextUndo,
    redoStack: nextRedo,
  });
}

export function clearIkQuarantineAndReinitialize(scopeKey: string): IkStoreMutationResult {
  hydrateIkRigStoreFromStorage();

  if (envelopeQuarantined) {
    const prevBuckets = new Map(Array.from(buckets.entries(), ([k, v]) => [k, cloneBucket(v)]));
    const prevQuarantined = new Map(quarantinedScopes.entries());
    const prevEnvQuarantined = envelopeQuarantined;
    const prevEnvReason = envelopeQuarantineReason;
    const prevEnvRaw = envelopeCorruptRaw;
    const prevGoodRaw = lastKnownGoodSerialized;

    envelopeQuarantined = false;
    envelopeQuarantineReason = null;
    envelopeCorruptRaw = null;
    buckets = new Map();
    quarantinedScopes = new Map();

    const removeRes = removeStorageKey();
    if (!removeRes.ok) {
      // Full 3-point rollback preserving initial corrupt raw payload
      envelopeQuarantined = prevEnvQuarantined;
      envelopeQuarantineReason = prevEnvReason;
      envelopeCorruptRaw = prevEnvRaw;
      buckets = prevBuckets;
      quarantinedScopes = prevQuarantined;
      lastKnownGoodSerialized = prevGoodRaw;
      restoreStorageBestEffort(prevEnvRaw ?? prevGoodRaw);
      clearSnapshotCache();
      notifyListeners();
      return { ok: false, changed: false, error: removeRes.error };
    }

    lastKnownGoodSerialized = null;
    clearSnapshotCache();
    notifyListeners();
    return { ok: true, changed: true, error: null };
  }

  const prevMarker = quarantinedScopes.get(scopeKey);
  if (!prevMarker) {
    return { ok: true, changed: false, error: null };
  }
  const prevRaw = lastKnownGoodSerialized;
  quarantinedScopes.delete(scopeKey);
  buckets.set(scopeKey, createDefaultBucket());
  const serialized = serializeEnvelope(buckets, quarantinedScopes);
  const writeRes = writeStorageRaw(serialized);
  if (!writeRes.ok) {
    quarantinedScopes.set(scopeKey, prevMarker);
    buckets.delete(scopeKey);
    restoreStorageBestEffort(prevRaw);
    clearSnapshotCache();
    notifyListeners();
    return { ok: false, changed: false, error: writeRes.error };
  }
  lastKnownGoodSerialized = serialized;
  clearSnapshotCache();
  notifyListeners();
  return { ok: true, changed: true, error: null };
}

export function isPollutedScopeKeyRef(scopeKey: string): boolean {
  return isPollutedKey(scopeKey);
}
