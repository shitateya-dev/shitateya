/**
 * Scoped Persistence Store for Cel Scene Lighting Studio (Issue #1365).
 *
 * Security & Integrity Guarantees:
 * - Reversible tagged projectId encoding (`d:` for default, `p:<encodeURIComponent>` for explicit IDs)
 *   so default, "", null, undefined, pre-encoded strings, __quarantined, and all 6 polluted keys
 *   never collide or pollute default buckets.
 * - Separate normal & quarantine localStorage keys.
 * - Zero `localStorage.setItem` / `removeItem` during hydrate or collapsed render (SSR safe).
 * - Non-destructive hydration of BOTH normal+quarantine or quarantine-only state.
 * - Unhydrated guard on every mutator / undo / redo / clear.
 * - Pre-write UTF-8 4 MiB check.
 * - Entry-array envelope serialization with `Map` + `Object.create(null)` + `Object.hasOwn`.
 * - Full 5-item rollback (normal key + quarantine key + memory + undo/redo stacks +
 *   unconditional `lastError = prevLastError` + `prevRawCache`) on ALL write paths including
 *   `clearTopLevelCorruption()` silent readback mismatch or partial removeItem failure.
 * - 50-step Undo/Redo (same-value no-op does not consume history).
 */

import { useSyncExternalStore } from "react";
import {
  areLightingConfigsEqual,
  CEL_LIGHTING_FORMAT,
  CEL_LIGHTING_SCHEMA_VERSION,
  CEL_LIGHTING_STORAGE_MAX_BYTES,
  type CelLightingConfig,
  cloneLightingConfig,
  createDefaultLightingConfig,
  STORAGE_SCAN_LIMITS,
  scanAndParseStrictJson,
  utf8ByteLength,
  validateLightingConfigStrict,
} from "./celSceneLightingEngine";

export const CEL_LIGHTING_STORAGE_KEY = "shitateya.cel_scene_lighting.v1";
export const CEL_LIGHTING_QUARANTINE_KEY = "shitateya.cel_scene_lighting.quarantine.v1";
export const CEL_LIGHTING_HISTORY_LIMIT = 50;

export interface CelLightingBucket {
  readonly config: CelLightingConfig;
  readonly undoStack: readonly CelLightingConfig[];
  readonly redoStack: readonly CelLightingConfig[];
}

export interface CelLightingQuarantineEntry {
  readonly __quarantined: true;
  readonly rawPayload: string;
  readonly reason: string;
}

export interface CelLightingSnapshot {
  readonly scopeKey: string;
  readonly hydrated: boolean;
  readonly config: CelLightingConfig;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly scopeQuarantined: boolean;
  readonly topLevelCorrupted: boolean;
  readonly lastError: string | null;
}

export interface CelLightingActionResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly error: string | null;
}

const DEFAULT_TAG = "d:";
const PROJECT_TAG = "p:";
const UNHYDRATED_ERROR = "保存領域の初期化が完了していないため操作を実行できません。";
const QUARANTINE_SCOPE_REASON =
  "この作品の保存データが破損していたため隔離しました。隔離解除の確認操作で初期状態へ復旧できます。";
const TOP_LEVEL_CORRUPT_REASON =
  "保存領域の全体データが破損していたため保護しています。隔離解除の確認操作で初期状態へ復旧できます。";

export function encodeLightingScopeKey(projectId?: string | null): string {
  if (typeof projectId !== "string") return DEFAULT_TAG;
  const trimmed = projectId.trim();
  if (trimmed.length === 0) return DEFAULT_TAG;
  return `${PROJECT_TAG}${encodeURIComponent(trimmed)}`;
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

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function cloneBucket(bucket: CelLightingBucket): CelLightingBucket {
  return {
    config: cloneLightingConfig(bucket.config),
    undoStack: bucket.undoStack.map(cloneLightingConfig),
    redoStack: bucket.redoStack.map(cloneLightingConfig),
  };
}

function cloneBucketsMap(src: Map<string, CelLightingBucket>): Map<string, CelLightingBucket> {
  const next = new Map<string, CelLightingBucket>();
  for (const [k, v] of src.entries()) next.set(k, cloneBucket(v));
  return next;
}

function cloneQuarantineMap(
  src: Map<string, CelLightingQuarantineEntry>,
): Map<string, CelLightingQuarantineEntry> {
  const next = new Map<string, CelLightingQuarantineEntry>();
  for (const [k, v] of src.entries()) {
    next.set(
      k,
      Object.assign(Object.create(null), {
        __quarantined: true as const,
        rawPayload: v.rawPayload,
        reason: v.reason,
      }),
    );
  }
  return next;
}

function makeQuarantineEntry(raw: unknown, reason: string): CelLightingQuarantineEntry {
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
  });
}

function isQuarantineEntry(v: unknown): v is CelLightingQuarantineEntry {
  return (
    isPlainObject(v) &&
    Object.hasOwn(v, "__quarantined") &&
    v.__quarantined === true &&
    Object.hasOwn(v, "rawPayload") &&
    typeof v.rawPayload === "string" &&
    Object.hasOwn(v, "reason") &&
    typeof v.reason === "string"
  );
}

function validateStack(raw: unknown): readonly CelLightingConfig[] | null {
  if (!Array.isArray(raw) || raw.length > CEL_LIGHTING_HISTORY_LIMIT) return null;
  const out: CelLightingConfig[] = [];
  for (const item of raw) {
    const res = validateLightingConfigStrict(item);
    if (!res.ok) return null;
    out.push(res.config);
  }
  return out;
}

// Module state
let isHydrated = false;
let topLevelCorrupted = false;
let lastError: string | null = null;
let prevRawCache: { normal: string | null; quarantine: string | null } = {
  normal: null,
  quarantine: null,
};
let buckets = new Map<string, CelLightingBucket>();
let quarantinedScopes = new Map<string, CelLightingQuarantineEntry>();
const snapshotCache = new Map<string, CelLightingSnapshot>();
const listeners = new Set<() => void>();

function clearSnapshotCache(): void {
  snapshotCache.clear();
}

function notify(): void {
  clearSnapshotCache();
  for (const listener of listeners) listener();
}

function serializeNormalEnvelope(targetBuckets: Map<string, CelLightingBucket>): string {
  const entries: Array<[string, CelLightingBucket]> = [];
  for (const [scopeKey, bucket] of targetBuckets.entries()) {
    entries.push([
      scopeKey,
      {
        config: cloneLightingConfig(bucket.config),
        undoStack: bucket.undoStack.map(cloneLightingConfig),
        redoStack: bucket.redoStack.map(cloneLightingConfig),
      },
    ]);
  }
  return JSON.stringify({
    format: CEL_LIGHTING_FORMAT,
    version: CEL_LIGHTING_SCHEMA_VERSION,
    entries,
  });
}

function serializeQuarantineEnvelope(
  targetQuarantined: Map<string, CelLightingQuarantineEntry>,
  topCorruptRaw: string | null,
): string {
  const entries: Array<[string, CelLightingQuarantineEntry]> = [];
  for (const [scopeKey, entry] of targetQuarantined.entries()) {
    entries.push([
      scopeKey,
      {
        __quarantined: true,
        rawPayload: entry.rawPayload,
        reason: entry.reason,
      },
    ]);
  }
  return JSON.stringify({
    format: `${CEL_LIGHTING_FORMAT}.quarantine`,
    version: CEL_LIGHTING_SCHEMA_VERSION,
    topLevelCorruptRaw: topCorruptRaw,
    entries,
  });
}

function readRawPair(storage: Storage): { normal: string | null; quarantine: string | null } {
  return {
    normal: storage.getItem(CEL_LIGHTING_STORAGE_KEY),
    quarantine: storage.getItem(CEL_LIGHTING_QUARANTINE_KEY),
  };
}

function restoreStorageBestEffort(prev: {
  normal: string | null;
  quarantine: string | null;
}): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (prev.normal === null) storage.removeItem(CEL_LIGHTING_STORAGE_KEY);
    else storage.setItem(CEL_LIGHTING_STORAGE_KEY, prev.normal);
  } catch {
    // Secondary rollback failure absorbed
  }
  try {
    if (prev.quarantine === null) storage.removeItem(CEL_LIGHTING_QUARANTINE_KEY);
    else storage.setItem(CEL_LIGHTING_QUARANTINE_KEY, prev.quarantine);
  } catch {
    // Secondary rollback failure absorbed
  }
}

interface RollbackFrame {
  readonly buckets: Map<string, CelLightingBucket>;
  readonly quarantinedScopes: Map<string, CelLightingQuarantineEntry>;
  readonly topLevelCorrupted: boolean;
  readonly lastError: string | null;
  readonly prevRawCache: { normal: string | null; quarantine: string | null };
}

function captureRollbackFrame(): RollbackFrame {
  return {
    buckets: cloneBucketsMap(buckets),
    quarantinedScopes: cloneQuarantineMap(quarantinedScopes),
    topLevelCorrupted,
    lastError,
    prevRawCache: { normal: prevRawCache.normal, quarantine: prevRawCache.quarantine },
  };
}

function applyRollbackFrame(frame: RollbackFrame, restoreStorage: boolean): void {
  buckets = frame.buckets;
  quarantinedScopes = frame.quarantinedScopes;
  topLevelCorrupted = frame.topLevelCorrupted;
  lastError = frame.lastError;
  prevRawCache = frame.prevRawCache;
  if (restoreStorage) {
    restoreStorageBestEffort(frame.prevRawCache);
  }
}

function persistBothKeysWithReadback(
  nextNormal: string | null,
  nextQuarantine: string | null,
): { ok: true } | { ok: false; wrote: boolean; error: string } {
  const combinedBytes =
    (nextNormal !== null ? utf8ByteLength(nextNormal) : 0) +
    (nextQuarantine !== null ? utf8ByteLength(nextQuarantine) : 0);
  if (combinedBytes > CEL_LIGHTING_STORAGE_MAX_BYTES) {
    return {
      ok: false,
      wrote: false,
      error: `合算保存サイズが上限（${CEL_LIGHTING_STORAGE_MAX_BYTES.toLocaleString("en-US")} B）を超えています。`,
    };
  }
  const storage = getStorage();
  if (!storage) {
    prevRawCache = { normal: nextNormal, quarantine: nextQuarantine };
    return { ok: true };
  }
  try {
    if (nextNormal === null) storage.removeItem(CEL_LIGHTING_STORAGE_KEY);
    else storage.setItem(CEL_LIGHTING_STORAGE_KEY, nextNormal);
    if (nextQuarantine === null) storage.removeItem(CEL_LIGHTING_QUARANTINE_KEY);
    else storage.setItem(CEL_LIGHTING_QUARANTINE_KEY, nextQuarantine);
  } catch {
    return {
      ok: false,
      wrote: true,
      error: "保存領域への書き込みに失敗しました（容量または権限を確認してください）。",
    };
  }
  // Strict readback verification (catches silent storage drop / mismatch)
  try {
    const check = readRawPair(storage);
    if (check.normal !== nextNormal || check.quarantine !== nextQuarantine) {
      return {
        ok: false,
        wrote: true,
        error: "保存データの読み戻し照合に失敗したため直前状態へ巻き戻しました。",
      };
    }
  } catch {
    return {
      ok: false,
      wrote: true,
      error: "保存データの読み戻し確認に失敗したため直前状態へ巻き戻しました。",
    };
  }
  prevRawCache = { normal: nextNormal, quarantine: nextQuarantine };
  return { ok: true };
}

/**
 * Non-destructive hydration: ZERO `localStorage.setItem` / `removeItem` calls!
 */
export function hydrateLightingFromStorage(): void {
  const nextBuckets = new Map<string, CelLightingBucket>();
  const nextQuarantined = new Map<string, CelLightingQuarantineEntry>();
  let nextTopCorrupt = false;
  let nextError: string | null = null;
  let rawNormal: string | null = null;
  let rawQuarantine: string | null = null;

  const storage = getStorage();
  if (storage) {
    try {
      rawNormal = storage.getItem(CEL_LIGHTING_STORAGE_KEY);
      rawQuarantine = storage.getItem(CEL_LIGHTING_QUARANTINE_KEY);
    } catch {
      nextTopCorrupt = true;
      nextError = "保存領域の読み込みに失敗しました。";
    }
  }

  // 1. Hydrate quarantine key independently (even if normal key is absent or corrupt)
  if (rawQuarantine !== null) {
    const qScan = scanAndParseStrictJson(rawQuarantine, STORAGE_SCAN_LIMITS);
    if (!qScan.ok || !isPlainObject(qScan.value)) {
      nextTopCorrupt = true;
      nextError = TOP_LEVEL_CORRUPT_REASON;
    } else {
      const qEnv = qScan.value;
      const allowedQ = new Set(["format", "version", "topLevelCorruptRaw", "entries"]);
      const qKeysOk = Object.keys(qEnv).every((k) => allowedQ.has(k));
      if (
        !qKeysOk ||
        qEnv.format !== `${CEL_LIGHTING_FORMAT}.quarantine` ||
        qEnv.version !== CEL_LIGHTING_SCHEMA_VERSION ||
        !Array.isArray(qEnv.entries)
      ) {
        nextTopCorrupt = true;
        nextError = TOP_LEVEL_CORRUPT_REASON;
      } else {
        if (qEnv.topLevelCorruptRaw !== null && typeof qEnv.topLevelCorruptRaw !== "string") {
          nextTopCorrupt = true;
          nextError = TOP_LEVEL_CORRUPT_REASON;
        } else if (
          typeof qEnv.topLevelCorruptRaw === "string" &&
          qEnv.topLevelCorruptRaw.length > 0
        ) {
          nextTopCorrupt = true;
          nextError = TOP_LEVEL_CORRUPT_REASON;
        }
        const seenQ = new Set<string>();
        for (const row of qEnv.entries) {
          if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string") {
            nextTopCorrupt = true;
            nextError = TOP_LEVEL_CORRUPT_REASON;
            break;
          }
          const [scopeKey, entry] = row;
          if (seenQ.has(scopeKey) || !isQuarantineEntry(entry)) {
            nextTopCorrupt = true;
            nextError = TOP_LEVEL_CORRUPT_REASON;
            break;
          }
          seenQ.add(scopeKey);
          nextQuarantined.set(scopeKey, makeQuarantineEntry(entry.rawPayload, entry.reason));
        }
      }
    }
  }

  // 2. Hydrate normal key
  if (rawNormal !== null && !nextTopCorrupt) {
    const nScan = scanAndParseStrictJson(rawNormal, STORAGE_SCAN_LIMITS);
    if (!nScan.ok || !isPlainObject(nScan.value)) {
      nextTopCorrupt = true;
      nextError = TOP_LEVEL_CORRUPT_REASON;
    } else {
      const nEnv = nScan.value;
      const allowedN = new Set(["format", "version", "entries"]);
      const nKeysOk = Object.keys(nEnv).every((k) => allowedN.has(k));
      if (
        !nKeysOk ||
        nEnv.format !== CEL_LIGHTING_FORMAT ||
        nEnv.version !== CEL_LIGHTING_SCHEMA_VERSION ||
        !Array.isArray(nEnv.entries)
      ) {
        nextTopCorrupt = true;
        nextError = TOP_LEVEL_CORRUPT_REASON;
      } else {
        const seenN = new Set<string>();
        for (const row of nEnv.entries) {
          if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string") {
            nextTopCorrupt = true;
            nextError = TOP_LEVEL_CORRUPT_REASON;
            break;
          }
          const [scopeKey, rawEntry] = row;
          if (seenN.has(scopeKey)) {
            nextTopCorrupt = true;
            nextError = TOP_LEVEL_CORRUPT_REASON;
            break;
          }
          seenN.add(scopeKey);
          if (isQuarantineEntry(rawEntry)) {
            nextQuarantined.set(
              scopeKey,
              makeQuarantineEntry(rawEntry.rawPayload, rawEntry.reason),
            );
            continue;
          }
          if (!isPlainObject(rawEntry)) {
            nextQuarantined.set(scopeKey, makeQuarantineEntry(rawEntry, QUARANTINE_SCOPE_REASON));
            continue;
          }
          const cfgRes = validateLightingConfigStrict(rawEntry.config);
          const undoRes = validateStack(rawEntry.undoStack);
          const redoRes = validateStack(rawEntry.redoStack);
          if (!cfgRes.ok || !undoRes || !redoRes) {
            nextQuarantined.set(scopeKey, makeQuarantineEntry(rawEntry, QUARANTINE_SCOPE_REASON));
            continue;
          }
          if (!nextQuarantined.has(scopeKey)) {
            nextBuckets.set(scopeKey, {
              config: cfgRes.config,
              undoStack: undoRes,
              redoStack: redoRes,
            });
          }
        }
      }
    }
  }

  buckets = nextBuckets;
  quarantinedScopes = nextQuarantined;
  topLevelCorrupted = nextTopCorrupt;
  lastError = nextError;
  prevRawCache = { normal: rawNormal, quarantine: rawQuarantine };
  isHydrated = true;
  clearSnapshotCache();
}

export function getLightingSnapshot(projectId?: string | null): CelLightingSnapshot {
  if (!isHydrated) {
    hydrateLightingFromStorage();
  }
  const scopeKey = encodeLightingScopeKey(projectId);
  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;

  const bucket = buckets.get(scopeKey);
  const config = bucket ? cloneLightingConfig(bucket.config) : createDefaultLightingConfig();
  const undoCount = bucket ? bucket.undoStack.length : 0;
  const redoCount = bucket ? bucket.redoStack.length : 0;
  const scopeQuarantined = quarantinedScopes.has(scopeKey);
  const activeError = topLevelCorrupted
    ? (lastError ?? TOP_LEVEL_CORRUPT_REASON)
    : scopeQuarantined
      ? (quarantinedScopes.get(scopeKey)?.reason ?? QUARANTINE_SCOPE_REASON)
      : lastError;

  const snap: CelLightingSnapshot = {
    scopeKey,
    hydrated: isHydrated,
    config,
    undoCount,
    redoCount,
    canUndo: !topLevelCorrupted && !scopeQuarantined && undoCount > 0,
    canRedo: !topLevelCorrupted && !scopeQuarantined && redoCount > 0,
    scopeQuarantined,
    topLevelCorrupted,
    lastError: activeError,
  };
  snapshotCache.set(scopeKey, snap);
  return snap;
}

export function subscribeLightingStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useCelLightingSnapshot(projectId?: string | null): CelLightingSnapshot {
  return useSyncExternalStore(
    subscribeLightingStore,
    () => getLightingSnapshot(projectId),
    () => ({
      scopeKey: encodeLightingScopeKey(projectId),
      hydrated: false,
      config: createDefaultLightingConfig(),
      undoCount: 0,
      redoCount: 0,
      canUndo: false,
      canRedo: false,
      scopeQuarantined: false,
      topLevelCorrupted: false,
      lastError: null,
    }),
  );
}

function buildNextQuarantineSerialized(): string | null {
  if (quarantinedScopes.size === 0 && !topLevelCorrupted) return null;
  return serializeQuarantineEnvelope(quarantinedScopes, null);
}

export function commitLightingConfig(
  projectId: string | null | undefined,
  nextRawConfig: CelLightingConfig,
): CelLightingActionResult {
  if (!isHydrated) {
    return { ok: false, changed: false, error: UNHYDRATED_ERROR };
  }
  const scopeKey = encodeLightingScopeKey(projectId);
  if (topLevelCorrupted) {
    return { ok: false, changed: false, error: TOP_LEVEL_CORRUPT_REASON };
  }
  if (quarantinedScopes.has(scopeKey)) {
    return { ok: false, changed: false, error: QUARANTINE_SCOPE_REASON };
  }
  const valid = validateLightingConfigStrict(nextRawConfig);
  if (!valid.ok) {
    return { ok: false, changed: false, error: valid.error };
  }
  const currentBucket = buckets.get(scopeKey);
  const currentConfig = currentBucket ? currentBucket.config : createDefaultLightingConfig();
  if (areLightingConfigsEqual(currentConfig, valid.config)) {
    return { ok: true, changed: false, error: null };
  }

  const frame = captureRollbackFrame();
  const nextUndo = [
    ...(currentBucket ? currentBucket.undoStack : []),
    cloneLightingConfig(currentConfig),
  ];
  if (nextUndo.length > CEL_LIGHTING_HISTORY_LIMIT) {
    nextUndo.splice(0, nextUndo.length - CEL_LIGHTING_HISTORY_LIMIT);
  }
  buckets.set(scopeKey, {
    config: cloneLightingConfig(valid.config),
    undoStack: nextUndo,
    redoStack: [],
  });
  lastError = null;

  const nextNormal = serializeNormalEnvelope(buckets);
  const nextQuarantine = buildNextQuarantineSerialized();
  const write = persistBothKeysWithReadback(nextNormal, nextQuarantine);
  if (!write.ok) {
    applyRollbackFrame(frame, write.wrote);
    notify();
    return { ok: false, changed: false, error: write.error };
  }
  notify();
  return { ok: true, changed: true, error: null };
}

export function undoLightingConfig(projectId?: string | null): CelLightingActionResult {
  if (!isHydrated) return { ok: false, changed: false, error: UNHYDRATED_ERROR };
  const scopeKey = encodeLightingScopeKey(projectId);
  if (topLevelCorrupted) return { ok: false, changed: false, error: TOP_LEVEL_CORRUPT_REASON };
  if (quarantinedScopes.has(scopeKey)) {
    return { ok: false, changed: false, error: QUARANTINE_SCOPE_REASON };
  }
  const bucket = buckets.get(scopeKey);
  if (!bucket || bucket.undoStack.length === 0) {
    return { ok: false, changed: false, error: "元に戻せる履歴がありません。" };
  }

  const frame = captureRollbackFrame();
  const nextUndo = bucket.undoStack.slice(0, -1);
  const prevConfig = bucket.undoStack[bucket.undoStack.length - 1];
  const nextRedo = [...bucket.redoStack, cloneLightingConfig(bucket.config)];
  if (nextRedo.length > CEL_LIGHTING_HISTORY_LIMIT) {
    nextRedo.splice(0, nextRedo.length - CEL_LIGHTING_HISTORY_LIMIT);
  }
  buckets.set(scopeKey, {
    config: cloneLightingConfig(prevConfig),
    undoStack: nextUndo,
    redoStack: nextRedo,
  });
  lastError = null;

  const write = persistBothKeysWithReadback(
    serializeNormalEnvelope(buckets),
    buildNextQuarantineSerialized(),
  );
  if (!write.ok) {
    applyRollbackFrame(frame, write.wrote);
    notify();
    return { ok: false, changed: false, error: write.error };
  }
  notify();
  return { ok: true, changed: true, error: null };
}

export function redoLightingConfig(projectId?: string | null): CelLightingActionResult {
  if (!isHydrated) return { ok: false, changed: false, error: UNHYDRATED_ERROR };
  const scopeKey = encodeLightingScopeKey(projectId);
  if (topLevelCorrupted) return { ok: false, changed: false, error: TOP_LEVEL_CORRUPT_REASON };
  if (quarantinedScopes.has(scopeKey)) {
    return { ok: false, changed: false, error: QUARANTINE_SCOPE_REASON };
  }
  const bucket = buckets.get(scopeKey);
  if (!bucket || bucket.redoStack.length === 0) {
    return { ok: false, changed: false, error: "やり直せる履歴がありません。" };
  }

  const frame = captureRollbackFrame();
  const nextRedo = bucket.redoStack.slice(0, -1);
  const nextConfig = bucket.redoStack[bucket.redoStack.length - 1];
  const nextUndo = [...bucket.undoStack, cloneLightingConfig(bucket.config)];
  if (nextUndo.length > CEL_LIGHTING_HISTORY_LIMIT) {
    nextUndo.splice(0, nextUndo.length - CEL_LIGHTING_HISTORY_LIMIT);
  }
  buckets.set(scopeKey, {
    config: cloneLightingConfig(nextConfig),
    undoStack: nextUndo,
    redoStack: nextRedo,
  });
  lastError = null;

  const write = persistBothKeysWithReadback(
    serializeNormalEnvelope(buckets),
    buildNextQuarantineSerialized(),
  );
  if (!write.ok) {
    applyRollbackFrame(frame, write.wrote);
    notify();
    return { ok: false, changed: false, error: write.error };
  }
  notify();
  return { ok: true, changed: true, error: null };
}

export function clearScopeQuarantine(projectId?: string | null): CelLightingActionResult {
  if (!isHydrated) return { ok: false, changed: false, error: UNHYDRATED_ERROR };
  const scopeKey = encodeLightingScopeKey(projectId);
  const frame = captureRollbackFrame();
  quarantinedScopes.delete(scopeKey);
  buckets.set(scopeKey, {
    config: createDefaultLightingConfig(),
    undoStack: [],
    redoStack: [],
  });
  lastError = null;

  const nextNormal = serializeNormalEnvelope(buckets);
  const nextQuarantine = buildNextQuarantineSerialized();
  const write = persistBothKeysWithReadback(nextNormal, nextQuarantine);
  if (!write.ok) {
    applyRollbackFrame(frame, write.wrote);
    notify();
    return { ok: false, changed: false, error: write.error };
  }
  notify();
  return { ok: true, changed: true, error: null };
}

/**
 * Clears top-level corruption across BOTH normal & quarantine keys.
 * Full 5-item rollback (both storage keys + memory + stacks + unconditional `lastError = prevLastError`
 * + `prevRawCache`) on removeItem exception OR silent readback mismatch!
 */
export function clearTopLevelCorruption(): CelLightingActionResult {
  if (!isHydrated) return { ok: false, changed: false, error: UNHYDRATED_ERROR };
  const frame = captureRollbackFrame();
  buckets = new Map<string, CelLightingBucket>();
  quarantinedScopes = new Map<string, CelLightingQuarantineEntry>();
  topLevelCorrupted = false;
  lastError = null;

  const write = persistBothKeysWithReadback(null, null);
  if (!write.ok) {
    applyRollbackFrame(frame, write.wrote);
    notify();
    return { ok: false, changed: false, error: write.error };
  }
  notify();
  return { ok: true, changed: true, error: null };
}

/** Test-only helper to reset in-memory hydration state cleanly between scenarios. */
export function __resetLightingStoreForTests(hydratedState = false): void {
  isHydrated = hydratedState;
  topLevelCorrupted = false;
  lastError = null;
  prevRawCache = { normal: null, quarantine: null };
  buckets = new Map<string, CelLightingBucket>();
  quarantinedScopes = new Map<string, CelLightingQuarantineEntry>();
  clearSnapshotCache();
}
