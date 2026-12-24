/**
 * Scoped Persistence Store for 2D Puppet Mesh Deform Studio (Issue #1313).
 *
 * Security & Integrity Guarantees:
 * - Scope separation by normalized `projectId` (default: "default") + `layerName` (default: "default")
 * - `useSyncExternalStore` subscription
 * - 50-step Undo/Redo history per scope; no-op updates never push history
 * - `Map` + `Object.create(null)` + `Object.hasOwn` everywhere (prototype pollution immune)
 * - Unhydrated protection on every mutator / undo / redo / clear
 * - Strict size/node/depth separation: single-pack 1 MiB / 10k / 16 vs aggregate storage 4 MiB / 100k / 16
 * - Per-scope quarantine with uncontaminated `__quarantined` marker; sibling scopes untouched
 * - All normal writes/undo/redo blocked while quarantined (never overwrites raw corrupt data)
 * - Explicit clear UI action with 3-point rollback (storage + memory + undo/redo stacks)
 * - Top-level envelope corruption clear failure performs full 3-point rollback, preserving initial raw payload
 */

import { useSyncExternalStore } from "react";
import {
  areConfigsEqual,
  clonePuppetMeshConfig,
  createDefaultPuppetMeshConfig,
  isPollutedKey,
  PUPPET_MESH_FORMAT,
  PUPPET_MESH_MAX_DEPTH,
  PUPPET_MESH_SCHEMA_VERSION,
  PUPPET_MESH_STORAGE_MAX_NODES,
  PUPPET_MESH_STORAGE_MAX_UTF8_BYTES,
  type PuppetMeshConfig,
  scanAndParseStrictJson,
  validateConfigStrict,
} from "./puppetMeshDeformEngine";

export const PUPPET_MESH_STORAGE_KEY = "shitateya.photo.puppetMeshDeform.v1";
export const PUPPET_MESH_HISTORY_LIMIT = 50;

export interface QuarantinedScopeMarker {
  readonly __quarantined: true;
  readonly rawPayload: string;
  readonly reason: string;
}

export interface PuppetMeshBucket {
  readonly config: PuppetMeshConfig;
  readonly undoStack: readonly PuppetMeshConfig[];
  readonly redoStack: readonly PuppetMeshConfig[];
}

export interface PuppetMeshSnapshot {
  readonly scopeKey: string;
  readonly config: PuppetMeshConfig;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly alertMessage: string | null;
}

export interface PuppetStoreMutationResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly error: string | null;
}

type PersistedScopeEntry = PuppetMeshBucket | QuarantinedScopeMarker;

const DEFAULT_PART = "default";
const DEFAULT_QUARANTINE_REASON =
  "保存データが破損していたため隔離しました。確認操作で隔離を解除すると初期状態へ復旧できます。";
const ENVELOPE_QUARANTINE_REASON =
  "保存領域の全体データが破損していたため保護しています。確認操作で隔離を解除すると初期状態へ復旧できます。";

export function buildPuppetScopeKey(projectId?: string | null, layerName?: string | null): string {
  const safeProject =
    typeof projectId === "string" && projectId.trim().length > 0 ? projectId.trim() : DEFAULT_PART;
  const safeLayer =
    typeof layerName === "string" && layerName.trim().length > 0 ? layerName.trim() : DEFAULT_PART;
  return `${encodeURIComponent(safeProject)}::${encodeURIComponent(safeLayer)}`;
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

function isQuarantinedMarker(v: unknown): v is QuarantinedScopeMarker {
  return (
    isPlainRecord(v) &&
    Object.hasOwn(v, "__quarantined") &&
    v.__quarantined === true &&
    typeof v.rawPayload === "string" &&
    typeof v.reason === "string"
  );
}

function cloneBucket(bucket: PuppetMeshBucket): PuppetMeshBucket {
  return {
    config: clonePuppetMeshConfig(bucket.config),
    undoStack: bucket.undoStack.map(clonePuppetMeshConfig),
    redoStack: bucket.redoStack.map(clonePuppetMeshConfig),
  };
}

function createDefaultBucket(): PuppetMeshBucket {
  return {
    config: createDefaultPuppetMeshConfig(),
    undoStack: [],
    redoStack: [],
  };
}

let hydrated = false;
let envelopeQuarantined = false;
let envelopeQuarantineReason: string | null = null;
let envelopeCorruptRaw: string | null = null;
let lastKnownGoodSerialized: string | null = null;
let buckets = new Map<string, PuppetMeshBucket>();
let quarantinedScopes = new Map<string, QuarantinedScopeMarker>();
const snapshotCache = new Map<string, PuppetMeshSnapshot>();
const listeners = new Set<() => void>();

function clearSnapshotCache(): void {
  snapshotCache.clear();
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function makeQuarantineMarker(raw: unknown, reason: string): QuarantinedScopeMarker {
  let rawPayload = "";
  try {
    rawPayload = typeof raw === "string" ? raw : JSON.stringify(raw);
  } catch {
    rawPayload = "[unserializable]";
  }
  return {
    __quarantined: true,
    rawPayload,
    reason,
  };
}

function validateStack(rawStack: unknown): readonly PuppetMeshConfig[] | null {
  if (!Array.isArray(rawStack)) return null;
  if (rawStack.length > PUPPET_MESH_HISTORY_LIMIT) return null;
  const out: PuppetMeshConfig[] = [];
  for (const item of rawStack) {
    const res = validateConfigStrict(item);
    if (!res.ok) return null;
    out.push(res.config);
  }
  return out;
}

function serializeEnvelope(
  targetBuckets: Map<string, PuppetMeshBucket>,
  targetQuarantined: Map<string, QuarantinedScopeMarker>,
): string {
  const scopes: Record<string, PersistedScopeEntry> = Object.create(null) as Record<
    string,
    PersistedScopeEntry
  >;
  for (const [key, bucket] of targetBuckets.entries()) {
    if (isPollutedKey(key)) continue;
    scopes[key] = {
      config: clonePuppetMeshConfig(bucket.config),
      undoStack: bucket.undoStack.map(clonePuppetMeshConfig),
      redoStack: bucket.redoStack.map(clonePuppetMeshConfig),
    };
  }
  for (const [key, marker] of targetQuarantined.entries()) {
    if (isPollutedKey(key)) continue;
    scopes[key] = {
      __quarantined: true,
      rawPayload: marker.rawPayload,
      reason: marker.reason,
    };
  }
  return JSON.stringify({
    format: PUPPET_MESH_FORMAT,
    schemaVersion: PUPPET_MESH_SCHEMA_VERSION,
    scopes,
  });
}

function writeStorageRaw(serialized: string): { ok: true } | { ok: false; error: string } {
  const storage = getStorage();
  if (!storage) return { ok: true };
  try {
    storage.setItem(PUPPET_MESH_STORAGE_KEY, serialized);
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
    storage.removeItem(PUPPET_MESH_STORAGE_KEY);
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
      storage.removeItem(PUPPET_MESH_STORAGE_KEY);
    } else {
      storage.setItem(PUPPET_MESH_STORAGE_KEY, prevRaw);
    }
  } catch {
    // Capture secondary rollback failure cleanly without throwing
  }
}

export function hydratePuppetMeshStoreFromStorage(): void {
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
    raw = storage.getItem(PUPPET_MESH_STORAGE_KEY);
  } catch {
    envelopeQuarantined = true;
    envelopeQuarantineReason = ENVELOPE_QUARANTINE_REASON;
    envelopeCorruptRaw = null;
    return;
  }
  if (raw === null || raw.length === 0) return;

  const parsedRes = scanAndParseStrictJson(raw, {
    maxUtf8Bytes: PUPPET_MESH_STORAGE_MAX_UTF8_BYTES,
    maxNodes: PUPPET_MESH_STORAGE_MAX_NODES,
    maxDepth: PUPPET_MESH_MAX_DEPTH,
  });
  if (!parsedRes.ok || !isPlainRecord(parsedRes.value)) {
    envelopeQuarantined = true;
    envelopeQuarantineReason = ENVELOPE_QUARANTINE_REASON;
    envelopeCorruptRaw = raw;
    return;
  }

  const root = parsedRes.value;
  if (
    root.format !== PUPPET_MESH_FORMAT ||
    root.schemaVersion !== PUPPET_MESH_SCHEMA_VERSION ||
    !isPlainRecord(root.scopes)
  ) {
    envelopeQuarantined = true;
    envelopeQuarantineReason = ENVELOPE_QUARANTINE_REASON;
    envelopeCorruptRaw = raw;
    return;
  }

  const scopes = root.scopes;
  for (const scopeKey of Object.keys(scopes)) {
    if (isPollutedKey(scopeKey)) {
      envelopeQuarantined = true;
      envelopeQuarantineReason = ENVELOPE_QUARANTINE_REASON;
      envelopeCorruptRaw = raw;
      buckets.clear();
      quarantinedScopes.clear();
      return;
    }
    const entry = scopes[scopeKey];
    if (isQuarantinedMarker(entry)) {
      quarantinedScopes.set(scopeKey, {
        __quarantined: true,
        rawPayload: entry.rawPayload,
        reason: entry.reason,
      });
      continue;
    }
    if (!isPlainRecord(entry)) {
      quarantinedScopes.set(scopeKey, makeQuarantineMarker(entry, DEFAULT_QUARANTINE_REASON));
      continue;
    }
    const cfgRes = validateConfigStrict(entry.config);
    const undoRes = validateStack(entry.undoStack ?? []);
    const redoRes = validateStack(entry.redoStack ?? []);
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

  // Persist normalized last known good snapshot reference only in memory (ZERO setItem during hydrate!)
  lastKnownGoodSerialized = raw;
}

export function resetPuppetMeshStoreForTest(): void {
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

export function getPuppetMeshSnapshot(scopeKey: string): PuppetMeshSnapshot {
  hydratePuppetMeshStoreFromStorage();
  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;

  if (envelopeQuarantined) {
    const snap: PuppetMeshSnapshot = {
      scopeKey,
      config: createDefaultPuppetMeshConfig(),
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
    const snap: PuppetMeshSnapshot = {
      scopeKey,
      config: createDefaultPuppetMeshConfig(),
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
  const snap: PuppetMeshSnapshot = {
    scopeKey,
    config: clonePuppetMeshConfig(bucket.config),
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

export function subscribePuppetMeshStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePuppetMeshSnapshot(scopeKey: string): PuppetMeshSnapshot {
  return useSyncExternalStore(
    subscribePuppetMeshStore,
    () => getPuppetMeshSnapshot(scopeKey),
    () => getPuppetMeshSnapshot(scopeKey),
  );
}

function commitWithRollback(
  scopeKey: string,
  nextBucket: PuppetMeshBucket,
): PuppetStoreMutationResult {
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

export function commitPuppetMeshConfig(
  scopeKey: string,
  nextConfig: PuppetMeshConfig,
): PuppetStoreMutationResult {
  hydratePuppetMeshStoreFromStorage();
  if (isPollutedKey(scopeKey)) {
    return { ok: false, changed: false, error: "不正なスコープキーです。" };
  }
  if (envelopeQuarantined || quarantinedScopes.has(scopeKey)) {
    return {
      ok: false,
      changed: false,
      error: "隔離中のため変更できません。明示的に隔離を解除してください。",
    };
  }
  const validated = validateConfigStrict(nextConfig);
  if (!validated.ok) {
    return { ok: false, changed: false, error: validated.error };
  }

  const current = buckets.get(scopeKey) ?? createDefaultBucket();
  if (areConfigsEqual(current.config, validated.config)) {
    return { ok: true, changed: false, error: null };
  }

  const undoStack = [...current.undoStack, clonePuppetMeshConfig(current.config)];
  if (undoStack.length > PUPPET_MESH_HISTORY_LIMIT) {
    undoStack.splice(0, undoStack.length - PUPPET_MESH_HISTORY_LIMIT);
  }
  const nextBucket: PuppetMeshBucket = {
    config: clonePuppetMeshConfig(validated.config),
    undoStack,
    redoStack: [],
  };
  return commitWithRollback(scopeKey, nextBucket);
}

export function undoPuppetMesh(scopeKey: string): PuppetStoreMutationResult {
  hydratePuppetMeshStoreFromStorage();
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
  const nextRedo = [...current.redoStack, clonePuppetMeshConfig(current.config)];
  if (nextRedo.length > PUPPET_MESH_HISTORY_LIMIT) {
    nextRedo.splice(0, nextRedo.length - PUPPET_MESH_HISTORY_LIMIT);
  }
  return commitWithRollback(scopeKey, {
    config: clonePuppetMeshConfig(target),
    undoStack: nextUndo,
    redoStack: nextRedo,
  });
}

export function redoPuppetMesh(scopeKey: string): PuppetStoreMutationResult {
  hydratePuppetMeshStoreFromStorage();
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
  const nextUndo = [...current.undoStack, clonePuppetMeshConfig(current.config)];
  if (nextUndo.length > PUPPET_MESH_HISTORY_LIMIT) {
    nextUndo.splice(0, nextUndo.length - PUPPET_MESH_HISTORY_LIMIT);
  }
  return commitWithRollback(scopeKey, {
    config: clonePuppetMeshConfig(target),
    undoStack: nextUndo,
    redoStack: nextRedo,
  });
}

export function clearQuarantineAndReinitialize(scopeKey: string): PuppetStoreMutationResult {
  hydratePuppetMeshStoreFromStorage();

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
      // Full 3-point rollback: preserve initial raw corrupt payload if no known-good existed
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
