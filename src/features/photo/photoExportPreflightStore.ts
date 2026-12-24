/**
 * Scoped Persistence Store for Photo Export Preflight Studio (Issue #1383).
 *
 * Security & Integrity Guarantees:
 * - Reversible tagged projectId encoding (`d:` for default/empty/null, `p:<encodeURIComponent>`
 *   for explicit IDs with lone-surrogate guard) so default, "", null, pre-encoded strings,
 *   __quarantined, and all 6 polluted keys never collide.
 * - Separate fixed normal & quarantine localStorage keys.
 * - Non-destructive hydration (`setItem`/`removeItem` 0 times during hydrate or collapsed render).
 * - Clears `snapshotCache = new Map()` during hydrate so SSR/SecurityError recovery propagates.
 * - Unhydrated guard & `prevRead` failure early rejection on every write path.
 * - Pre-write aggregate UTF-8 4 MiB & 100,000 nodes check (recovery clear bypasses oversize).
 * - Deadlock-free `clearTopLevelCorruption()` even when BOTH normal & quarantine keys are corrupt.
 * - Full rollback (normal key + quarantine key + memory + undo/redo stacks +
 *   unconditional `lastError = prevLastError` + `prevRawCache` with absent-key removeItem
 *   and secondary-exception absorption) on ALL write paths incl. silent readback mismatch.
 * - Errors surfaced unconditionally via returned `{ ok: false, error }`.
 * - 50-step Undo/Redo (same-value no-op does not consume history).
 */

import { useSyncExternalStore } from "react";
import {
  arePreflightConfigsEqual,
  clonePreflightConfig,
  createDefaultPreflightConfig,
  PHOTO_EXPORT_FORMAT,
  PHOTO_EXPORT_SCHEMA_VERSION,
  type PhotoExportPreflightConfig,
  STORAGE_MAX_NODES,
  STORAGE_MAX_UTF8_BYTES,
  STORAGE_SCAN_LIMITS,
  scanAndParseStrictJson,
  utf8ByteLength,
  validatePreflightConfigStrict,
} from "./photoExportPreflightEngine";

export const PREFLIGHT_STORAGE_KEY = "shitateya.photo_export_preflight.v1";
export const PREFLIGHT_QUARANTINE_KEY = "shitateya.photo_export_preflight.quarantine.v1";
export const PREFLIGHT_HISTORY_LIMIT = 50;

export interface PreflightBucket {
  readonly config: PhotoExportPreflightConfig;
  readonly undoStack: readonly PhotoExportPreflightConfig[];
  readonly redoStack: readonly PhotoExportPreflightConfig[];
}

export interface PreflightQuarantineEntry {
  readonly __quarantined: true;
  readonly rawPayload: string;
  readonly reason: string;
}

export interface PreflightSnapshot {
  readonly scopeKey: string;
  readonly hydrated: boolean;
  readonly config: PhotoExportPreflightConfig;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly scopeQuarantined: boolean;
  readonly topLevelCorrupted: boolean;
  readonly lastError: string | null;
}

export interface PreflightActionResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly error: string | null;
}

const DEFAULT_TAG = "d:";
const PROJECT_TAG = "p:";
const UNHYDRATED_ERROR = "保存領域の初期化が完了していないため操作を実行できません。";
const PREV_READ_ERROR = "保存領域の事前読み取りに失敗したため書き込みを中断しました。";
const QUARANTINE_SCOPE_REASON =
  "この作品の保存データが破損していたため隔離しました。隔離解除の確認操作で初期状態へ復旧できます。";
const TOP_LEVEL_CORRUPT_REASON =
  "保存領域の全体データが破損していたため保護しています。隔離解除の確認操作で初期状態へ復旧できます。";

function sanitizeLoneSurrogates(str: string): string {
  let out = "";
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          out += str[i] + str[i + 1];
          i += 1;
          continue;
        }
      }
      out += "\uFFFD";
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      out += "\uFFFD";
      continue;
    }
    out += str[i];
  }
  return out;
}

export function encodePreflightScopeKey(projectId?: string | null): string {
  if (typeof projectId !== "string") return DEFAULT_TAG;
  const trimmed = projectId.trim();
  if (trimmed.length === 0) return DEFAULT_TAG;
  return `${PROJECT_TAG}${encodeURIComponent(sanitizeLoneSurrogates(trimmed))}`;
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

function cloneBucket(b: PreflightBucket): PreflightBucket {
  return {
    config: clonePreflightConfig(b.config),
    undoStack: b.undoStack.map(clonePreflightConfig),
    redoStack: b.redoStack.map(clonePreflightConfig),
  };
}

function cloneBucketsMap(src: Map<string, PreflightBucket>): Map<string, PreflightBucket> {
  const next = new Map<string, PreflightBucket>();
  for (const [k, v] of src.entries()) next.set(k, cloneBucket(v));
  return next;
}

function cloneQuarantineMap(
  src: Map<string, PreflightQuarantineEntry>,
): Map<string, PreflightQuarantineEntry> {
  const next = new Map<string, PreflightQuarantineEntry>();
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

function makeQuarantineEntry(raw: unknown, reason: string): PreflightQuarantineEntry {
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

function isQuarantineEntry(v: unknown): v is PreflightQuarantineEntry {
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

function validateStack(raw: unknown): readonly PhotoExportPreflightConfig[] | null {
  if (!Array.isArray(raw) || raw.length > PREFLIGHT_HISTORY_LIMIT) return null;
  const out: PhotoExportPreflightConfig[] = [];
  for (const item of raw) {
    const res = validatePreflightConfigStrict(item);
    if (!res.ok) return null;
    out.push(res.config);
  }
  return out;
}

function countSerializedNodes(serialized: string): number {
  let count = 0;
  let inString = false;
  let escaped = false;
  let inToken = false;
  for (let i = 0; i < serialized.length; i += 1) {
    const ch = serialized[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      inToken = false;
      count += 1;
      continue;
    }
    if (ch === "{" || ch === "[") {
      inToken = false;
      count += 1;
      continue;
    }
    if (
      ch === "}" ||
      ch === "]" ||
      ch === "," ||
      ch === ":" ||
      ch === " " ||
      ch === "\n" ||
      ch === "\r" ||
      ch === "\t"
    ) {
      inToken = false;
      continue;
    }
    if (!inToken) {
      inToken = true;
      count += 1;
    }
  }
  return count;
}

// Module state
let isHydrated = false;
let topLevelCorrupted = false;
let lastError: string | null = null;
let prevRawCache: { normal: string | null; quarantine: string | null } = {
  normal: null,
  quarantine: null,
};
let buckets = new Map<string, PreflightBucket>();
let quarantinedScopes = new Map<string, PreflightQuarantineEntry>();
let snapshotCache = new Map<string, PreflightSnapshot>();
const serverSnapshotCache = new Map<string, PreflightSnapshot>();
const listeners = new Set<() => void>();

function clearSnapshotCache(): void {
  snapshotCache = new Map();
}

function notify(): void {
  clearSnapshotCache();
  for (const listener of listeners) listener();
}

function serializeNormalEnvelope(targetBuckets: Map<string, PreflightBucket>): string {
  const entries: Array<[string, PreflightBucket]> = [];
  for (const [scopeKey, bucket] of targetBuckets.entries()) {
    entries.push([
      scopeKey,
      {
        config: clonePreflightConfig(bucket.config),
        undoStack: bucket.undoStack.map(clonePreflightConfig),
        redoStack: bucket.redoStack.map(clonePreflightConfig),
      },
    ]);
  }
  return JSON.stringify({
    format: PHOTO_EXPORT_FORMAT,
    version: PHOTO_EXPORT_SCHEMA_VERSION,
    entries,
  });
}

function serializeQuarantineEnvelope(
  targetQuarantined: Map<string, PreflightQuarantineEntry>,
  topCorruptRaw: string | null,
): string {
  const entries: Array<[string, PreflightQuarantineEntry]> = [];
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
    format: `${PHOTO_EXPORT_FORMAT}.quarantine`,
    version: PHOTO_EXPORT_SCHEMA_VERSION,
    topLevelCorruptRaw: topCorruptRaw,
    entries,
  });
}

function tryReadRawPair(
  storage: Storage,
): { ok: true; normal: string | null; quarantine: string | null } | { ok: false } {
  try {
    return {
      ok: true,
      normal: storage.getItem(PREFLIGHT_STORAGE_KEY),
      quarantine: storage.getItem(PREFLIGHT_QUARANTINE_KEY),
    };
  } catch {
    return { ok: false };
  }
}

function restoreStorageBestEffort(prev: {
  normal: string | null;
  quarantine: string | null;
}): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (prev.normal === null) storage.removeItem(PREFLIGHT_STORAGE_KEY);
    else storage.setItem(PREFLIGHT_STORAGE_KEY, prev.normal);
  } catch {
    // Secondary rollback exception absorbed
  }
  try {
    if (prev.quarantine === null) storage.removeItem(PREFLIGHT_QUARANTINE_KEY);
    else storage.setItem(PREFLIGHT_QUARANTINE_KEY, prev.quarantine);
  } catch {
    // Secondary rollback exception absorbed
  }
}

interface RollbackFrame {
  readonly buckets: Map<string, PreflightBucket>;
  readonly quarantinedScopes: Map<string, PreflightQuarantineEntry>;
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

function applyRollbackFrame(frame: RollbackFrame): void {
  // Storage restoration is performed exactly once against live prevRead inside persistBothKeysWithReadback.
  buckets = frame.buckets;
  quarantinedScopes = frame.quarantinedScopes;
  topLevelCorrupted = frame.topLevelCorrupted;
  lastError = frame.lastError;
  prevRawCache = frame.prevRawCache;
}

function persistBothKeysWithReadback(
  nextNormal: string | null,
  nextQuarantine: string | null,
  allowClearRecovery = false,
): { ok: true } | { ok: false; wrote: boolean; error: string } {
  if (!allowClearRecovery) {
    const combinedBytes =
      (nextNormal !== null ? utf8ByteLength(nextNormal) : 0) +
      (nextQuarantine !== null ? utf8ByteLength(nextQuarantine) : 0);
    if (combinedBytes > STORAGE_MAX_UTF8_BYTES) {
      return {
        ok: false,
        wrote: false,
        error: `合算保存サイズが上限（${STORAGE_MAX_UTF8_BYTES.toLocaleString("en-US")} B）を超えています。`,
      };
    }
    const combinedNodes =
      (nextNormal !== null ? countSerializedNodes(nextNormal) : 0) +
      (nextQuarantine !== null ? countSerializedNodes(nextQuarantine) : 0);
    if (combinedNodes > STORAGE_MAX_NODES) {
      return {
        ok: false,
        wrote: false,
        error: `合算保存ノード数が上限（${STORAGE_MAX_NODES.toLocaleString("en-US")}）を超えています。`,
      };
    }
  }

  const storage = getStorage();
  if (!storage) {
    prevRawCache = { normal: nextNormal, quarantine: nextQuarantine };
    return { ok: true };
  }

  // Early reject on prevRead failure
  const prevRead = tryReadRawPair(storage);
  if (!prevRead.ok) {
    return { ok: false, wrote: false, error: PREV_READ_ERROR };
  }
  const restoreTarget = { normal: prevRead.normal, quarantine: prevRead.quarantine };

  try {
    if (nextNormal === null) storage.removeItem(PREFLIGHT_STORAGE_KEY);
    else storage.setItem(PREFLIGHT_STORAGE_KEY, nextNormal);
    if (nextQuarantine === null) storage.removeItem(PREFLIGHT_QUARANTINE_KEY);
    else storage.setItem(PREFLIGHT_QUARANTINE_KEY, nextQuarantine);
  } catch {
    restoreStorageBestEffort(restoreTarget);
    return {
      ok: false,
      wrote: true,
      error: "保存領域への書き込みに失敗しました（容量または権限を確認してください）。",
    };
  }

  const check = tryReadRawPair(storage);
  if (!check.ok || check.normal !== nextNormal || check.quarantine !== nextQuarantine) {
    restoreStorageBestEffort(restoreTarget);
    return {
      ok: false,
      wrote: true,
      error: "保存データの読み戻し照合に失敗したため直前状態へ巻き戻しました。",
    };
  }

  prevRawCache = { normal: nextNormal, quarantine: nextQuarantine };
  return { ok: true };
}

/**
 * Non-destructive hydration: ZERO `localStorage.setItem` / `removeItem` calls!
 */
export function hydratePreflightFromStorage(): void {
  const nextBuckets = new Map<string, PreflightBucket>();
  const nextQuarantined = new Map<string, PreflightQuarantineEntry>();
  let nextTopCorrupt = false;
  let nextError: string | null = null;
  let rawNormal: string | null = null;
  let rawQuarantine: string | null = null;

  const storage = getStorage();
  if (storage) {
    const read = tryReadRawPair(storage);
    if (!read.ok) {
      nextTopCorrupt = true;
      nextError = "保存領域の読み込みに失敗しました。";
    } else {
      rawNormal = read.normal;
      rawQuarantine = read.quarantine;
    }
  }

  const ALLOWED_Q = new Set(["format", "version", "topLevelCorruptRaw", "entries"]);
  const ALLOWED_N = new Set(["format", "version", "entries"]);
  const ALLOWED_Q_ENTRY = new Set(["__quarantined", "rawPayload", "reason"]);

  // 1. Hydrate quarantine key independently (even when normal key is absent or corrupt)
  if (rawQuarantine !== null && !nextTopCorrupt) {
    const qScan = scanAndParseStrictJson(rawQuarantine, STORAGE_SCAN_LIMITS);
    if (!qScan.ok || !isPlainObject(qScan.value)) {
      nextTopCorrupt = true;
      nextError = TOP_LEVEL_CORRUPT_REASON;
    } else {
      const qEnv = qScan.value;
      const qKeysOk = Object.keys(qEnv).every((k) => ALLOWED_Q.has(k));
      if (
        !qKeysOk ||
        !Object.hasOwn(qEnv, "format") ||
        !Object.hasOwn(qEnv, "version") ||
        !Object.hasOwn(qEnv, "topLevelCorruptRaw") ||
        !Object.hasOwn(qEnv, "entries") ||
        qEnv.format !== `${PHOTO_EXPORT_FORMAT}.quarantine` ||
        qEnv.version !== PHOTO_EXPORT_SCHEMA_VERSION ||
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
          if (
            seenQ.has(scopeKey) ||
            !isQuarantineEntry(entry) ||
            Object.keys(entry).some((k) => !ALLOWED_Q_ENTRY.has(k))
          ) {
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
      const nKeysOk = Object.keys(nEnv).every((k) => ALLOWED_N.has(k));
      if (
        !nKeysOk ||
        !Object.hasOwn(nEnv, "format") ||
        !Object.hasOwn(nEnv, "version") ||
        !Object.hasOwn(nEnv, "entries") ||
        nEnv.format !== PHOTO_EXPORT_FORMAT ||
        nEnv.version !== PHOTO_EXPORT_SCHEMA_VERSION ||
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
          const cfgRes = validatePreflightConfigStrict(
            Object.hasOwn(rawEntry, "config") ? rawEntry.config : undefined,
          );
          const undoRes = validateStack(
            Object.hasOwn(rawEntry, "undoStack") ? rawEntry.undoStack : undefined,
          );
          const redoRes = validateStack(
            Object.hasOwn(rawEntry, "redoStack") ? rawEntry.redoStack : undefined,
          );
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

export function getPreflightSnapshot(projectId?: string | null): PreflightSnapshot {
  if (!isHydrated) {
    hydratePreflightFromStorage();
  }
  const scopeKey = encodePreflightScopeKey(projectId);
  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;

  const bucket = buckets.get(scopeKey);
  const config = bucket ? clonePreflightConfig(bucket.config) : createDefaultPreflightConfig();
  const undoCount = bucket ? bucket.undoStack.length : 0;
  const redoCount = bucket ? bucket.redoStack.length : 0;
  const scopeQuarantined = quarantinedScopes.has(scopeKey);
  const activeError = topLevelCorrupted
    ? (lastError ?? TOP_LEVEL_CORRUPT_REASON)
    : scopeQuarantined
      ? (quarantinedScopes.get(scopeKey)?.reason ?? QUARANTINE_SCOPE_REASON)
      : lastError;

  const snap: PreflightSnapshot = {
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

export function subscribePreflightStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getServerPreflightSnapshot(projectId?: string | null): PreflightSnapshot {
  const scopeKey = encodePreflightScopeKey(projectId);
  const existing = serverSnapshotCache.get(scopeKey);
  if (existing) return existing;
  const snap: PreflightSnapshot = {
    scopeKey,
    hydrated: false,
    config: createDefaultPreflightConfig(),
    undoCount: 0,
    redoCount: 0,
    canUndo: false,
    canRedo: false,
    scopeQuarantined: false,
    topLevelCorrupted: false,
    lastError: null,
  };
  serverSnapshotCache.set(scopeKey, snap);
  return snap;
}

export function usePhotoExportPreflightSnapshot(projectId?: string | null): PreflightSnapshot {
  return useSyncExternalStore(
    subscribePreflightStore,
    () => getPreflightSnapshot(projectId),
    () => getServerPreflightSnapshot(projectId),
  );
}

function buildNextQuarantineSerialized(): string | null {
  if (quarantinedScopes.size === 0 && !topLevelCorrupted) return null;
  return serializeQuarantineEnvelope(quarantinedScopes, null);
}

export function commitPreflightConfig(
  projectId: string | null | undefined,
  nextRawConfig: PhotoExportPreflightConfig,
): PreflightActionResult {
  if (!isHydrated) {
    return { ok: false, changed: false, error: UNHYDRATED_ERROR };
  }
  const scopeKey = encodePreflightScopeKey(projectId);
  if (topLevelCorrupted) {
    return { ok: false, changed: false, error: TOP_LEVEL_CORRUPT_REASON };
  }
  if (quarantinedScopes.has(scopeKey)) {
    return { ok: false, changed: false, error: QUARANTINE_SCOPE_REASON };
  }
  const valid = validatePreflightConfigStrict(nextRawConfig);
  if (!valid.ok) {
    return { ok: false, changed: false, error: valid.error };
  }
  const currentBucket = buckets.get(scopeKey);
  const currentConfig = currentBucket ? currentBucket.config : createDefaultPreflightConfig();
  if (arePreflightConfigsEqual(currentConfig, valid.config)) {
    return { ok: true, changed: false, error: null };
  }

  const frame = captureRollbackFrame();
  const nextUndo = [
    ...(currentBucket ? currentBucket.undoStack : []),
    clonePreflightConfig(currentConfig),
  ];
  if (nextUndo.length > PREFLIGHT_HISTORY_LIMIT) {
    nextUndo.splice(0, nextUndo.length - PREFLIGHT_HISTORY_LIMIT);
  }
  buckets.set(scopeKey, {
    config: clonePreflightConfig(valid.config),
    undoStack: nextUndo,
    redoStack: [],
  });
  lastError = null;

  const write = persistBothKeysWithReadback(
    serializeNormalEnvelope(buckets),
    buildNextQuarantineSerialized(),
  );
  if (!write.ok) {
    applyRollbackFrame(frame);
    notify();
    return { ok: false, changed: false, error: write.error };
  }
  notify();
  return { ok: true, changed: true, error: null };
}

export function undoPreflightConfig(projectId?: string | null): PreflightActionResult {
  if (!isHydrated) return { ok: false, changed: false, error: UNHYDRATED_ERROR };
  const scopeKey = encodePreflightScopeKey(projectId);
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
  const nextRedo = [...bucket.redoStack, clonePreflightConfig(bucket.config)];
  if (nextRedo.length > PREFLIGHT_HISTORY_LIMIT) {
    nextRedo.splice(0, nextRedo.length - PREFLIGHT_HISTORY_LIMIT);
  }
  buckets.set(scopeKey, {
    config: clonePreflightConfig(prevConfig),
    undoStack: nextUndo,
    redoStack: nextRedo,
  });
  lastError = null;

  const write = persistBothKeysWithReadback(
    serializeNormalEnvelope(buckets),
    buildNextQuarantineSerialized(),
  );
  if (!write.ok) {
    applyRollbackFrame(frame);
    notify();
    return { ok: false, changed: false, error: write.error };
  }
  notify();
  return { ok: true, changed: true, error: null };
}

export function redoPreflightConfig(projectId?: string | null): PreflightActionResult {
  if (!isHydrated) return { ok: false, changed: false, error: UNHYDRATED_ERROR };
  const scopeKey = encodePreflightScopeKey(projectId);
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
  const nextUndo = [...bucket.undoStack, clonePreflightConfig(bucket.config)];
  if (nextUndo.length > PREFLIGHT_HISTORY_LIMIT) {
    nextUndo.splice(0, nextUndo.length - PREFLIGHT_HISTORY_LIMIT);
  }
  buckets.set(scopeKey, {
    config: clonePreflightConfig(nextConfig),
    undoStack: nextUndo,
    redoStack: nextRedo,
  });
  lastError = null;

  const write = persistBothKeysWithReadback(
    serializeNormalEnvelope(buckets),
    buildNextQuarantineSerialized(),
  );
  if (!write.ok) {
    applyRollbackFrame(frame);
    notify();
    return { ok: false, changed: false, error: write.error };
  }
  notify();
  return { ok: true, changed: true, error: null };
}

export function clearScopeQuarantine(projectId?: string | null): PreflightActionResult {
  if (!isHydrated) return { ok: false, changed: false, error: UNHYDRATED_ERROR };
  if (topLevelCorrupted) return { ok: false, changed: false, error: TOP_LEVEL_CORRUPT_REASON };
  const scopeKey = encodePreflightScopeKey(projectId);
  if (!quarantinedScopes.has(scopeKey)) {
    return { ok: true, changed: false, error: null };
  }
  const frame = captureRollbackFrame();
  quarantinedScopes.delete(scopeKey);
  buckets.set(scopeKey, {
    config: createDefaultPreflightConfig(),
    undoStack: [],
    redoStack: [],
  });
  lastError = null;

  const write = persistBothKeysWithReadback(
    serializeNormalEnvelope(buckets),
    buildNextQuarantineSerialized(),
  );
  if (!write.ok) {
    applyRollbackFrame(frame);
    notify();
    return { ok: false, changed: false, error: write.error };
  }
  notify();
  return { ok: true, changed: true, error: null };
}

/**
 * Deadlock-free clear across BOTH normal & quarantine keys (even if both are corrupted or oversized).
 * Performs full rollback on removeItem exception OR silent readback mismatch.
 */
export function clearTopLevelCorruption(): PreflightActionResult {
  if (!isHydrated) return { ok: false, changed: false, error: UNHYDRATED_ERROR };
  const frame = captureRollbackFrame();
  buckets = new Map<string, PreflightBucket>();
  quarantinedScopes = new Map<string, PreflightQuarantineEntry>();
  topLevelCorrupted = false;
  lastError = null;

  const write = persistBothKeysWithReadback(null, null, true);
  if (!write.ok) {
    applyRollbackFrame(frame);
    notify();
    return { ok: false, changed: false, error: write.error };
  }
  notify();
  return { ok: true, changed: true, error: null };
}

export function __resetPreflightStoreForTests(hydratedState = false): void {
  isHydrated = hydratedState;
  topLevelCorrupted = false;
  lastError = null;
  prevRawCache = { normal: null, quarantine: null };
  buckets = new Map<string, PreflightBucket>();
  quarantinedScopes = new Map<string, PreflightQuarantineEntry>();
  clearSnapshotCache();
}
