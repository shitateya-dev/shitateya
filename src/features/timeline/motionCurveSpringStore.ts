/**
 * Scope-isolated persistence store for Motion Curve, Spring Physics & Anime Koma Studio (Issue #1361).
 *
 * Durability & security contracts:
 * - Tagged reversible scopeKey (`proj=<tag>|clip=<tag>`): `undefined` -> `u:`, `""` -> `e:`,
 *   string `s` -> `s:${encodeURIComponent(s)}`. Zero collision with `"default-project"`, `"a::b"`,
 *   or any of the 6 polluted keys (`__proto__`, `constructor`, `prototype`, `toString`,
 *   `hasOwnProperty`, `valueOf`).
 * - Unsaved project (`undefined` / `""`) never pollutes a saved project bucket.
 * - Normal storage key and quarantine storage key are strictly separated (2-key design).
 * - Internal memory uses `Map` and serialized records use `Object.create(null)` + `Object.hasOwn`.
 * - Scopes and quarantine records are serialized as **entry arrays** (`[{ scopeKey, params }]`
 *   and `[{ scopeKey, raw }]`) so all 6 polluted keys round-trip safely.
 * - Read-only hydration (zero `setItem` calls during render or initial load, including when
 *   stored data is corrupted or quarantined).
 * - SSR / missing `localStorage` / throwing getter leaves `hydrated = false`.
 * - Combined 4 MiB / 100,000 AST node limit checked BEFORE writes (including quarantine key),
 *   separate from single pack 1 MiB / 10,000 AST node limit.
 * - Missing `params` in a scope entry or missing `raw` in a quarantine entry triggers
 *   top-level corruption (`readOnlyCacheCorrupted = true`), preserving raw bytes non-destructively.
 * - Full 3-point rollback (memory + Undo/Redo history + BOTH storage keys + `lastError` +
 *   `rawCache`) on ANY exception, combined-limit overflow, or silent readback mismatch across
 *   ALL write paths including `clearTopLevelCorruption()`.
 */

import { useSyncExternalStore } from "react";
import {
  cloneMotionParams,
  createDefaultMotionParams,
  getStorageJsonScanLimits,
  MOTION_LIMITS,
  type MotionCurveParams,
  motionParamsEqual,
  POLLUTED_KEYS,
  parseStrictJsonObject,
  scanStrictJson,
  utf8ByteLength,
  validateMotionParams,
} from "./motionCurveSpringEngine";

export const MOTION_STORAGE_KEY = "shitateya.timeline.motionCurveSpring.v1" as const;
export const MOTION_QUARANTINE_KEY = "shitateya.timeline.motionCurveSpring.quarantine.v1" as const;
export const MOTION_STORAGE_VERSION = 1 as const;
export const MAX_MOTION_HISTORY = 50;

export interface MotionStoreResult {
  readonly ok: boolean;
  readonly error: string | null;
}

export interface MotionScopeBucket {
  readonly current: MotionCurveParams;
  readonly past: readonly MotionCurveParams[];
  readonly future: readonly MotionCurveParams[];
}

export interface MotionScopeSnapshot {
  readonly scopeKey: string;
  readonly params: MotionCurveParams;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly historyCount: number;
  readonly quarantined: boolean;
  readonly readOnlyCacheCorrupted: boolean;
  readonly lastError: string | null;
  readonly hydrated: boolean;
}

const ALLOWED_NORMAL_ENVELOPE_KEYS: ReadonlySet<string> = new Set(["version", "scopes"]);
const ALLOWED_QUARANTINE_ENVELOPE_KEYS: ReadonlySet<string> = new Set(["version", "quarantined"]);
const ALLOWED_SCOPE_ENTRY_KEYS: ReadonlySet<string> = new Set(["scopeKey", "params"]);
const ALLOWED_QUARANTINE_ENTRY_KEYS: ReadonlySet<string> = new Set(["scopeKey", "raw"]);

function encodeScopePart(value: string | undefined | null): string {
  if (typeof value !== "string") return "u:";
  if (value.length === 0) return "e:";
  return `s:${encodeURIComponent(value)}`;
}

/**
 * Collision-free, injective, reversible scope key.
 * Never maps `undefined` or `""` onto `"default-project"`.
 */
export function makeMotionScopeKey(projectId?: string | null, clipId?: string | null): string {
  return `proj=${encodeScopePart(projectId)}|clip=${encodeScopePart(clipId)}`;
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined") return null;
    if (!("localStorage" in globalThis)) return null;
    const ls = (globalThis as { localStorage?: Storage }).localStorage;
    if (
      !ls ||
      typeof ls.getItem !== "function" ||
      typeof ls.setItem !== "function" ||
      typeof ls.removeItem !== "function"
    ) {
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

// ---------------------------------------------------------------------------
// Module state
// ---------------------------------------------------------------------------

let hydrated = false;
let readOnlyCacheCorrupted = false;
let lastError: string | null = null;
let rawNormalCache: string | null = null;
let rawQuarantineCache: string | null = null;

let buckets = new Map<string, MotionScopeBucket>();
let quarantinedEntries = new Map<string, unknown>();
const listeners = new Set<() => void>();
const snapshotCache = new Map<string, MotionScopeSnapshot>();

function cloneBucketsMap(src: Map<string, MotionScopeBucket>): Map<string, MotionScopeBucket> {
  const out = new Map<string, MotionScopeBucket>();
  for (const [k, b] of src.entries()) {
    out.set(k, {
      current: cloneMotionParams(b.current),
      past: b.past.map(cloneMotionParams),
      future: b.future.map(cloneMotionParams),
    });
  }
  return out;
}

function emitChange(): void {
  snapshotCache.clear();
  for (const listener of listeners) {
    listener();
  }
}

function safeReadKey(
  storage: Storage,
  key: string,
):
  | { readonly ok: true; readonly raw: string | null }
  | { readonly ok: false; readonly error: string } {
  try {
    const val = storage.getItem(key);
    return { ok: true, raw: typeof val === "string" ? val : val === null ? null : String(val) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "ストレージの読み込みに失敗しました。",
    };
  }
}

function restoreStorageKey(
  storage: Storage,
  key: string,
  prevReadOk: boolean,
  prevRaw: string | null,
): void {
  if (!prevReadOk) return; // Never overwrite unreadable raw bytes
  try {
    if (prevRaw === null) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, prevRaw);
    }
  } catch {
    // Best-effort rollback when underlying storage is throwing
  }
}

function buildNormalPayload(map: Map<string, MotionScopeBucket>): string {
  const scopes: Array<Record<string, unknown>> = [];
  for (const [scopeKey, bucket] of map.entries()) {
    const entry = Object.create(null) as Record<string, unknown>;
    entry.scopeKey = scopeKey;
    entry.params = cloneMotionParams(bucket.current);
    scopes.push(entry);
  }
  const envelope = Object.create(null) as Record<string, unknown>;
  envelope.version = MOTION_STORAGE_VERSION;
  envelope.scopes = scopes;
  return JSON.stringify(envelope);
}

function buildQuarantinePayload(qMap: Map<string, unknown>): string | null {
  if (qMap.size === 0) return null;
  const quarantined: Array<Record<string, unknown>> = [];
  for (const [scopeKey, raw] of qMap.entries()) {
    const entry = Object.create(null) as Record<string, unknown>;
    entry.scopeKey = scopeKey;
    entry.raw = raw;
    quarantined.push(entry);
  }
  const envelope = Object.create(null) as Record<string, unknown>;
  envelope.version = MOTION_STORAGE_VERSION;
  envelope.quarantined = quarantined;
  return JSON.stringify(envelope);
}

function parseStorageWithNodeCount(
  text: string,
):
  | { readonly ok: true; readonly value: unknown; readonly nodeCount: number }
  | { readonly ok: false; readonly error: string } {
  const scan = scanStrictJson(text, getStorageJsonScanLimits());
  if (!scan.ok) return scan;
  const parsed = parseStrictJsonObject(text, getStorageJsonScanLimits());
  if (!parsed.ok) return parsed;
  return { ok: true, value: parsed.value, nodeCount: scan.nodeCount };
}

/**
 * Hydrate normal + quarantine storage keys strictly read-only.
 * Zero `localStorage.setItem` calls under all circumstances.
 */
export function hydrateMotionStoreFromStorage(): void {
  const storage = getSafeStorage();
  if (!storage) {
    // SSR / missing localStorage / SecurityError: NEVER mark hydrated = true
    return;
  }

  const normalRead = safeReadKey(storage, MOTION_STORAGE_KEY);
  const quarRead = safeReadKey(storage, MOTION_QUARANTINE_KEY);
  if (!normalRead.ok || !quarRead.ok) {
    // getItem threw (e.g. SecurityError): leave hydrated = false and do not pollute state
    lastError = !normalRead.ok ? normalRead.error : !quarRead.ok ? quarRead.error : "読込失敗";
    return;
  }

  const nextBuckets = new Map<string, MotionScopeBucket>();
  const nextQuarantined = new Map<string, unknown>();
  let corrupted = false;
  let corrErr: string | null = null;

  rawNormalCache = normalRead.raw;
  rawQuarantineCache = quarRead.raw;

  const totalBytes =
    (normalRead.raw ? utf8ByteLength(normalRead.raw) : 0) +
    (quarRead.raw ? utf8ByteLength(quarRead.raw) : 0);
  if (totalBytes > MOTION_LIMITS.maxStorageBytes) {
    corrupted = true;
    corrErr = `保存データ合計サイズ（${totalBytes} B）が上限（${MOTION_LIMITS.maxStorageBytes} B）を超えています。`;
  }

  let combinedNodes = 0;

  // Parse quarantine key first (non-destructive restore)
  if (!corrupted && quarRead.raw !== null) {
    const qParsed = parseStorageWithNodeCount(quarRead.raw);
    if (!qParsed.ok || !isPlainRecord(qParsed.value)) {
      corrupted = true;
      corrErr = qParsed.ok
        ? "隔離データ形式が破損しています。"
        : `隔離データが破損しています: ${qParsed.error}`;
    } else {
      combinedNodes += qParsed.nodeCount;
      if (combinedNodes > MOTION_LIMITS.maxStorageNodes) {
        corrupted = true;
        corrErr = `保存データ合計ノード数が上限（${MOTION_LIMITS.maxStorageNodes}）を超えています。`;
      }
      const qEnv = qParsed.value;
      for (const k of Object.keys(qEnv)) {
        if (POLLUTED_KEYS.has(k) || !ALLOWED_QUARANTINE_ENVELOPE_KEYS.has(k)) {
          corrupted = true;
          corrErr = `隔離データに未知の項目「${k}」が含まれています。`;
          break;
        }
      }
      if (
        !corrupted &&
        (qEnv.version !== MOTION_STORAGE_VERSION || !Array.isArray(qEnv.quarantined))
      ) {
        corrupted = true;
        corrErr = "隔離データのバージョンまたは構造が不正です。";
      }
      if (!corrupted) {
        for (const item of qEnv.quarantined as unknown[]) {
          if (!isPlainRecord(item)) {
            corrupted = true;
            corrErr = "隔離エントリがオブジェクトではありません。";
            break;
          }
          for (const k of Object.keys(item)) {
            if (POLLUTED_KEYS.has(k) || !ALLOWED_QUARANTINE_ENTRY_KEYS.has(k)) {
              corrupted = true;
              corrErr = `隔離エントリに未知の項目「${k}」が含まれています。`;
              break;
            }
          }
          if (corrupted) break;
          if (
            !Object.hasOwn(item, "scopeKey") ||
            typeof item.scopeKey !== "string" ||
            item.scopeKey.length === 0
          ) {
            corrupted = true;
            corrErr = "隔離エントリの scopeKey が不正です。";
            break;
          }
          if (!Object.hasOwn(item, "raw")) {
            corrupted = true;
            corrErr = "隔離エントリに raw 項目が不足しています。";
            break;
          }
          if (nextQuarantined.has(item.scopeKey)) {
            corrupted = true;
            corrErr = `隔離エントリに重複 scopeKey「${item.scopeKey}」が存在します。`;
            break;
          }
          nextQuarantined.set(item.scopeKey, item.raw);
        }
      }
    }
  }

  // Parse normal key
  if (!corrupted && normalRead.raw !== null) {
    const nParsed = parseStorageWithNodeCount(normalRead.raw);
    if (!nParsed.ok || !isPlainRecord(nParsed.value)) {
      corrupted = true;
      corrErr = nParsed.ok
        ? "保存データ形式が破損しています。"
        : `保存データが破損しています: ${nParsed.error}`;
    } else {
      combinedNodes += nParsed.nodeCount;
      if (combinedNodes > MOTION_LIMITS.maxStorageNodes) {
        corrupted = true;
        corrErr = `保存データ合計ノード数が上限（${MOTION_LIMITS.maxStorageNodes}）を超えています。`;
      }
      const nEnv = nParsed.value;
      for (const k of Object.keys(nEnv)) {
        if (POLLUTED_KEYS.has(k) || !ALLOWED_NORMAL_ENVELOPE_KEYS.has(k)) {
          corrupted = true;
          corrErr = `保存データに未知の項目「${k}」が含まれています。`;
          break;
        }
      }
      if (!corrupted && (nEnv.version !== MOTION_STORAGE_VERSION || !Array.isArray(nEnv.scopes))) {
        corrupted = true;
        corrErr = "保存データのバージョンまたは構造が不正です。";
      }
      if (!corrupted) {
        const seenScopeKeys = new Set<string>();
        for (const item of nEnv.scopes as unknown[]) {
          if (!isPlainRecord(item)) {
            corrupted = true;
            corrErr = "スコープエントリがオブジェクトではありません。";
            break;
          }
          for (const k of Object.keys(item)) {
            if (POLLUTED_KEYS.has(k) || !ALLOWED_SCOPE_ENTRY_KEYS.has(k)) {
              corrupted = true;
              corrErr = `スコープエントリに未知の項目「${k}」が含まれています。`;
              break;
            }
          }
          if (corrupted) break;
          if (
            !Object.hasOwn(item, "scopeKey") ||
            typeof item.scopeKey !== "string" ||
            item.scopeKey.length === 0
          ) {
            corrupted = true;
            corrErr = "スコープエントリの scopeKey が不正です。";
            break;
          }
          if (!Object.hasOwn(item, "params")) {
            corrupted = true;
            corrErr = "スコープエントリに params 項目が不足しています。";
            break;
          }
          if (seenScopeKeys.has(item.scopeKey)) {
            corrupted = true;
            corrErr = `保存データに重複 scopeKey「${item.scopeKey}」が存在します。`;
            break;
          }
          seenScopeKeys.add(item.scopeKey);

          const validated = validateMotionParams(item.params);
          if (!validated.ok) {
            // Per-scope corruption -> isolate non-destructively in quarantined map
            nextQuarantined.set(item.scopeKey, item.params);
          } else {
            nextBuckets.set(item.scopeKey, {
              current: validated.value,
              past: [],
              future: [],
            });
          }
        }
      }
    }
  }

  buckets = nextBuckets;
  quarantinedEntries = nextQuarantined;
  readOnlyCacheCorrupted = corrupted;
  lastError = corrErr;
  hydrated = true;
  snapshotCache.clear();
}

function ensureHydrated(): void {
  if (!hydrated) {
    hydrateMotionStoreFromStorage();
  }
}

/**
 * Atomic 2-key write with full 3-point rollback (memory + history + BOTH storage keys +
 * lastError + raw caches) on ANY exception, combined-limit overflow, or silent readback mismatch.
 */
function persistWithRollback(
  nextBuckets: Map<string, MotionScopeBucket>,
  nextQuarantined: Map<string, unknown>,
  nextCorrupted: boolean,
  nextError: string | null,
  options?: { readonly allowWhileCorrupted?: boolean },
): MotionStoreResult {
  const prevBuckets = cloneBucketsMap(buckets);
  const prevQuarantined = new Map(quarantinedEntries);
  const prevCorrupted = readOnlyCacheCorrupted;
  const prevLastError = lastError;
  const prevRawNormalCache = rawNormalCache;
  const prevRawQuarantineCache = rawQuarantineCache;

  if (!hydrated) {
    return {
      ok: false,
      error: "ストレージの初期化が完了していないため書き込めません。",
    };
  }

  if (prevCorrupted && !options?.allowWhileCorrupted) {
    return {
      ok: false,
      error: "保存データ全体が破損して読取専用保護中のため書き込めません。",
    };
  }

  const storage = getSafeStorage();
  if (!storage) {
    return { ok: false, error: "ローカルストレージが利用できないため保存できません。" };
  }

  const prevNormalRead = safeReadKey(storage, MOTION_STORAGE_KEY);
  const prevQuarRead = safeReadKey(storage, MOTION_QUARANTINE_KEY);
  if (!prevNormalRead.ok || !prevQuarRead.ok) {
    return {
      ok: false,
      error: "書込前の既存ストレージ読み取りに失敗したため、保護のため書込を中断しました。",
    };
  }

  let normalPayload: string;
  let quarPayload: string | null;
  try {
    normalPayload = buildNormalPayload(nextBuckets);
    quarPayload = buildQuarantinePayload(nextQuarantined);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "保存データの直列化に失敗しました。",
    };
  }

  // Combined 4 MiB / 100,000 AST nodes guard BEFORE writing
  const totalBytes =
    utf8ByteLength(normalPayload) + (quarPayload !== null ? utf8ByteLength(quarPayload) : 0);
  if (totalBytes > MOTION_LIMITS.maxStorageBytes) {
    return {
      ok: false,
      error: `保存データ合計サイズ（${totalBytes} B）が上限（${MOTION_LIMITS.maxStorageBytes} B）を超えるため保存を中断しました。`,
    };
  }
  const nCheck = parseStorageWithNodeCount(normalPayload);
  if (!nCheck.ok) {
    return { ok: false, error: `通常保存データの検証に失敗しました: ${nCheck.error}` };
  }
  let totalNodes = nCheck.nodeCount;
  if (quarPayload !== null) {
    const qCheck = parseStorageWithNodeCount(quarPayload);
    if (!qCheck.ok) {
      return { ok: false, error: `隔離保存データの検証に失敗しました: ${qCheck.error}` };
    }
    totalNodes += qCheck.nodeCount;
  }
  if (totalNodes > MOTION_LIMITS.maxStorageNodes) {
    return {
      ok: false,
      error: `保存データ合計ノード数（${totalNodes}）が上限（${MOTION_LIMITS.maxStorageNodes}）を超えるため保存を中断しました。`,
    };
  }

  // Optimistically update memory state so commit is atomic on success, rolled back on ANY failure
  buckets = nextBuckets;
  quarantinedEntries = nextQuarantined;
  readOnlyCacheCorrupted = nextCorrupted;
  lastError = nextError;

  const rollback = (message: string): MotionStoreResult => {
    restoreStorageKey(
      storage,
      MOTION_STORAGE_KEY,
      prevNormalRead.ok,
      prevNormalRead.ok ? prevNormalRead.raw : null,
    );
    restoreStorageKey(
      storage,
      MOTION_QUARANTINE_KEY,
      prevQuarRead.ok,
      prevQuarRead.ok ? prevQuarRead.raw : null,
    );
    buckets = prevBuckets;
    quarantinedEntries = prevQuarantined;
    readOnlyCacheCorrupted = prevCorrupted;
    lastError = prevLastError;
    rawNormalCache = prevRawNormalCache;
    rawQuarantineCache = prevRawQuarantineCache;
    emitChange();
    return { ok: false, error: message };
  };

  try {
    storage.setItem(MOTION_STORAGE_KEY, normalPayload);
    if (quarPayload === null) {
      storage.removeItem(MOTION_QUARANTINE_KEY);
    } else {
      storage.setItem(MOTION_QUARANTINE_KEY, quarPayload);
    }

    // Readback verification (catches silent failures / tampered mocks)
    const verifyNormal = storage.getItem(MOTION_STORAGE_KEY);
    const verifyQuar = storage.getItem(MOTION_QUARANTINE_KEY);
    if (verifyNormal !== normalPayload || verifyQuar !== quarPayload) {
      return rollback("保存後の読み戻し検証に不一致が発生したため、変更をすべて巻き戻しました。");
    }

    rawNormalCache = normalPayload;
    rawQuarantineCache = quarPayload;
    emitChange();
    return { ok: true, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "ストレージ書込に失敗しました。";
    return rollback(`保存に失敗したため変更を巻き戻しました: ${msg}`);
  }
}

export function getMotionScopeSnapshot(scopeKey: string): MotionScopeSnapshot {
  ensureHydrated();
  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;

  const bucket = buckets.get(scopeKey);
  const params = bucket ? bucket.current : createDefaultMotionParams();
  const snap: MotionScopeSnapshot = {
    scopeKey,
    params,
    canUndo: bucket ? bucket.past.length > 0 : false,
    canRedo: bucket ? bucket.future.length > 0 : false,
    historyCount: bucket ? bucket.past.length : 0,
    quarantined: quarantinedEntries.has(scopeKey),
    readOnlyCacheCorrupted,
    lastError,
    hydrated,
  };
  snapshotCache.set(scopeKey, snap);
  return snap;
}

export function subscribeMotionStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMotionScopeSnapshot(scopeKey: string): MotionScopeSnapshot {
  return useSyncExternalStore(
    subscribeMotionStore,
    () => getMotionScopeSnapshot(scopeKey),
    () => getMotionScopeSnapshot(scopeKey),
  );
}

export const motionCurveSpringStoreActions = {
  commit(scopeKey: string, nextRaw: MotionCurveParams): MotionStoreResult {
    ensureHydrated();
    if (!hydrated) {
      return { ok: false, error: "ストレージの初期化が完了していないため編集できません。" };
    }
    if (readOnlyCacheCorrupted) {
      return { ok: false, error: "保存データ全体が破損して読取専用保護中のため編集できません。" };
    }
    if (quarantinedEntries.has(scopeKey)) {
      return {
        ok: false,
        error: "このスコープは隔離保護中のため編集できません。先に隔離を解除してください。",
      };
    }
    const validated = validateMotionParams(nextRaw);
    if (!validated.ok) {
      return { ok: false, error: validated.error };
    }
    const existing = buckets.get(scopeKey);
    const current = existing ? existing.current : createDefaultMotionParams();
    if (motionParamsEqual(current, validated.value)) {
      return { ok: true, error: null }; // no-op: do not consume history or write storage
    }
    const nextBuckets = cloneBucketsMap(buckets);
    const prevPast = existing ? existing.past : [];
    const nextPast = [...prevPast, cloneMotionParams(current)].slice(-MAX_MOTION_HISTORY);
    nextBuckets.set(scopeKey, {
      current: validated.value,
      past: nextPast,
      future: [],
    });
    return persistWithRollback(nextBuckets, new Map(quarantinedEntries), false, null);
  },

  undo(scopeKey: string): MotionStoreResult {
    ensureHydrated();
    if (!hydrated) {
      return { ok: false, error: "ストレージの初期化が完了していないため操作できません。" };
    }
    if (readOnlyCacheCorrupted) {
      return { ok: false, error: "保存データ全体が破損して読取専用保護中のため操作できません。" };
    }
    if (quarantinedEntries.has(scopeKey)) {
      return { ok: false, error: "このスコープは隔離保護中のため操作できません。" };
    }
    const existing = buckets.get(scopeKey);
    if (!existing || existing.past.length === 0) {
      return { ok: true, error: null };
    }
    const prev = existing.past[existing.past.length - 1];
    const nextBuckets = cloneBucketsMap(buckets);
    nextBuckets.set(scopeKey, {
      current: cloneMotionParams(prev),
      past: existing.past.slice(0, -1),
      future: [cloneMotionParams(existing.current), ...existing.future].slice(
        0,
        MAX_MOTION_HISTORY,
      ),
    });
    return persistWithRollback(nextBuckets, new Map(quarantinedEntries), false, null);
  },

  redo(scopeKey: string): MotionStoreResult {
    ensureHydrated();
    if (!hydrated) {
      return { ok: false, error: "ストレージの初期化が完了していないため操作できません。" };
    }
    if (readOnlyCacheCorrupted) {
      return { ok: false, error: "保存データ全体が破損して読取専用保護中のため操作できません。" };
    }
    if (quarantinedEntries.has(scopeKey)) {
      return { ok: false, error: "このスコープは隔離保護中のため操作できません。" };
    }
    const existing = buckets.get(scopeKey);
    if (!existing || existing.future.length === 0) {
      return { ok: true, error: null };
    }
    const next = existing.future[0];
    const nextBuckets = cloneBucketsMap(buckets);
    nextBuckets.set(scopeKey, {
      current: cloneMotionParams(next),
      past: [...existing.past, cloneMotionParams(existing.current)].slice(-MAX_MOTION_HISTORY),
      future: existing.future.slice(1),
    });
    return persistWithRollback(nextBuckets, new Map(quarantinedEntries), false, null);
  },

  clearScopeQuarantine(scopeKey: string): MotionStoreResult {
    ensureHydrated();
    if (!hydrated) {
      return { ok: false, error: "ストレージの初期化が完了していないため解除できません。" };
    }
    if (readOnlyCacheCorrupted) {
      return { ok: false, error: "保存データ全体が破損中のため個別隔離のみを解除できません。" };
    }
    if (!quarantinedEntries.has(scopeKey)) {
      return { ok: true, error: null };
    }
    const nextQuarantined = new Map(quarantinedEntries);
    nextQuarantined.delete(scopeKey);
    const nextBuckets = cloneBucketsMap(buckets);
    nextBuckets.delete(scopeKey);
    return persistWithRollback(nextBuckets, nextQuarantined, false, null);
  },

  clearTopLevelCorruption(): MotionStoreResult {
    ensureHydrated();
    if (!hydrated) {
      return { ok: false, error: "ストレージの初期化が完了していないため解除できません。" };
    }
    const nextBuckets = new Map<string, MotionScopeBucket>();
    const nextQuarantined = new Map<string, unknown>();
    return persistWithRollback(nextBuckets, nextQuarantined, false, null, {
      allowWhileCorrupted: true,
    });
  },

  /** Reset module cache strictly for isolated test cases (never called by production UI). */
  __resetForTests(): void {
    hydrated = false;
    readOnlyCacheCorrupted = false;
    lastError = null;
    rawNormalCache = null;
    rawQuarantineCache = null;
    buckets = new Map();
    quarantinedEntries = new Map();
    snapshotCache.clear();
  },

  /** Expose raw cache pointers strictly for verifying 3-point rollback in scenario tests. */
  __getDebugStateForTests(): {
    readonly hydrated: boolean;
    readonly readOnlyCacheCorrupted: boolean;
    readonly lastError: string | null;
    readonly rawNormalCache: string | null;
    readonly rawQuarantineCache: string | null;
    readonly bucketKeys: readonly string[];
    readonly quarantinedKeys: readonly string[];
  } {
    return {
      hydrated,
      readOnlyCacheCorrupted,
      lastError,
      rawNormalCache,
      rawQuarantineCache,
      bucketKeys: Array.from(buckets.keys()),
      quarantinedKeys: Array.from(quarantinedEntries.keys()),
    };
  },
};
