/**
 * Clip-scoped persistent store for Color Space Transform (CST) Studio (Issue #1325).
 *
 * Security & durability contracts:
 * - Top-level storage schema uses ENTRY ARRAYS (`entries: [[scopeKey, params], ...]`,
 *   `quarantinedEntries: [[scopeKey, rawSummary], ...]`) so all 6 polluted keys
 *   (`__proto__`, `constructor`, `prototype`, `toString`, `hasOwnProperty`, `valueOf`)
 *   plus `__quarantined` round-trip safely without loss, collision, or prototype pollution.
 * - Memory uses `Map`; plain object checks use `Object.hasOwn`.
 * - Read-only hydration: zero `localStorage.setItem` calls during render or initial load,
 *   even when corrupted or quarantined data is present.
 * - Unhydrated / SSR / `SecurityError` safety (`if (!storage) return;` BEFORE `hydrated = true`).
 * - Strict separation:
 *   - Single pack JSON limits: 1,048,576 B UTF-8 / 10,000 nodes / depth 16
 *   - Combined storage limits: 4,194,304 B UTF-8 / 100,000 nodes / depth 16
 *     (enforced on load AND pre-write, including `quarantinedEntries`).
 * - Top-level corruption (`readOnlyCacheCorrupted`) blocks writes across ALL scopes while
 *   preserving raw bytes non-destructively.
 * - Per-scope quarantine blocks writes ONLY for that scope while healthy sibling scopes stay
 *   readable/writable and preserve `quarantinedEntries`.
 * - Full 3-point rollback (memory + Undo/Redo history + storage) on EVERY write path
 *   (commit, import, quarantine clear, top-level corruption clear), safely swallowing
 *   exceptions if the rollback `setItem`/`removeItem` itself throws.
 */

import { useSyncExternalStore } from "react";
import {
  CST_PACK_FORMAT,
  CST_PACK_VERSION,
  CST_PREVIEW_NOTICE,
  type CstParams,
  cloneCstParams,
  createDefaultCstParams,
  cstParamsEqual,
  MAX_CST_JSON_DEPTH,
  MAX_CST_PACK_BYTES,
  MAX_CST_PACK_NODES,
  scanStrictJson,
  utf8ByteLength,
  validateCstParams,
} from "./colorSpaceTransformEngine";

export { MAX_CST_JSON_DEPTH, MAX_CST_PACK_BYTES, MAX_CST_PACK_NODES };

export const CST_STORAGE_KEY = "shitateya.timeline.cst.v1";
export const CST_STORAGE_FORMAT = "shitateya-cst-store";
export const CST_STORAGE_VERSION = 1;
export const MAX_CST_HISTORY = 50;

export const MAX_CST_STORAGE_BYTES = 4_194_304; // 4 MiB UTF-8
export const MAX_CST_STORAGE_NODES = 100_000;
export const MAX_CST_STORAGE_DEPTH = 16;

export interface CstStoreResult {
  readonly ok: boolean;
  readonly error: string | null;
}

export interface CstHistoryBucket {
  readonly current: CstParams;
  readonly past: readonly CstParams[];
  readonly future: readonly CstParams[];
}

export interface CstScopeSnapshot {
  readonly scopeKey: string;
  readonly params: CstParams;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly historyCount: number;
  readonly quarantined: boolean;
  readonly readOnlyCacheCorrupted: boolean;
  readonly recoveryNotice: string | null;
}

export function normalizeCstScopeKey(raw?: string | null): string {
  if (typeof raw !== "string") return "__default__";
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, 256) : "__default__";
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

// ---------------------------------------------------------------------------
// Module-level store state
// ---------------------------------------------------------------------------

let hydrated = false;
let readOnlyCacheCorrupted = false;
let topLevelRecoveryNotice: string | null = null;
let rawPreservedOnLoad: string | null = null;

const bucketsByScope = new Map<string, CstHistoryBucket>();
const quarantinedByScope = new Map<string, string>();
const listeners = new Set<() => void>();
const snapshotCache = new Map<string, CstScopeSnapshot>();

function emit(): void {
  snapshotCache.clear();
  for (const listener of listeners) {
    listener();
  }
}

function getOrCreateBucket(scopeKey: string): CstHistoryBucket {
  const existing = bucketsByScope.get(scopeKey);
  if (existing) return existing;
  const bucket: CstHistoryBucket = {
    current: createDefaultCstParams(),
    past: [],
    future: [],
  };
  bucketsByScope.set(scopeKey, bucket);
  return bucket;
}

function cloneBucket(bucket: CstHistoryBucket): CstHistoryBucket {
  return {
    current: cloneCstParams(bucket.current),
    past: bucket.past.map(cloneCstParams),
    future: bucket.future.map(cloneCstParams),
  };
}

function ensureHydrated(): void {
  if (hydrated) return;
  const storage = getSafeStorage();
  if (!storage) return;
  let raw: string | null = null;
  try {
    raw = storage.getItem(CST_STORAGE_KEY);
  } catch {
    return;
  }
  // Only mark hydrated once storage access succeeded without throwing.
  hydrated = true;
  if (raw === null) return;

  const scan = scanStrictJson(raw, {
    maxBytes: MAX_CST_STORAGE_BYTES,
    maxNodes: MAX_CST_STORAGE_NODES,
    maxDepth: MAX_CST_STORAGE_DEPTH,
    forbidReservedKeys: true,
  });
  if (!scan.ok) {
    readOnlyCacheCorrupted = true;
    rawPreservedOnLoad = raw;
    topLevelRecoveryNotice = `保存データが破損または上限超過のため読取専用で保護しています（${scan.error ?? "形式不正"}）`;
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    readOnlyCacheCorrupted = true;
    rawPreservedOnLoad = raw;
    topLevelRecoveryNotice = "保存データの解析に失敗したため読取専用で保護しています";
    return;
  }

  if (
    !isPlainRecord(parsed) ||
    !Object.hasOwn(parsed, "format") ||
    parsed.format !== CST_STORAGE_FORMAT ||
    !Object.hasOwn(parsed, "version") ||
    parsed.version !== CST_STORAGE_VERSION ||
    !Object.hasOwn(parsed, "entries") ||
    !Array.isArray(parsed.entries) ||
    !Object.hasOwn(parsed, "quarantinedEntries") ||
    !Array.isArray(parsed.quarantinedEntries)
  ) {
    readOnlyCacheCorrupted = true;
    rawPreservedOnLoad = raw;
    topLevelRecoveryNotice = "保存データのトップレベル構造が不正なため読取専用で保護しています";
    return;
  }

  for (const key of Object.keys(parsed)) {
    if (
      key !== "format" &&
      key !== "version" &&
      key !== "entries" &&
      key !== "quarantinedEntries"
    ) {
      readOnlyCacheCorrupted = true;
      rawPreservedOnLoad = raw;
      topLevelRecoveryNotice =
        "保存データに未知のトップレベルキーがあるため読取専用で保護しています";
      return;
    }
  }

  // Parse quarantinedEntries first (preserve non-destructively)
  const nextQuarantined = new Map<string, string>();
  for (const item of parsed.quarantinedEntries) {
    if (
      !Array.isArray(item) ||
      item.length !== 2 ||
      typeof item[0] !== "string" ||
      typeof item[1] !== "string"
    ) {
      readOnlyCacheCorrupted = true;
      rawPreservedOnLoad = raw;
      topLevelRecoveryNotice = "隔離データ配列が破損しているため読取専用で保護しています";
      return;
    }
    const key = normalizeCstScopeKey(item[0]);
    nextQuarantined.set(key, item[1]);
  }

  // Parse entries — per-scope invalid entries are isolated into quarantinedByScope,
  // including entries whose serialized JSON exceeds 1 MiB (never misclassified as top-level corruption!).
  const nextBuckets = new Map<string, CstHistoryBucket>();
  for (const item of parsed.entries) {
    if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== "string") {
      readOnlyCacheCorrupted = true;
      rawPreservedOnLoad = raw;
      topLevelRecoveryNotice = "保存エントリ配列の形式が不正なため読取専用で保護しています";
      return;
    }
    const scopeKey = normalizeCstScopeKey(item[0]);
    const rawEntry = item[1];
    let entryJson = "";
    try {
      entryJson = JSON.stringify(rawEntry);
    } catch {
      nextQuarantined.set(scopeKey, "直列化不能なデータ");
      continue;
    }
    if (utf8ByteLength(entryJson) > MAX_CST_PACK_BYTES) {
      nextQuarantined.set(scopeKey, "単一クリップ上限（1 MiB）超過");
      continue;
    }
    const validated = validateCstParams(rawEntry);
    if (!validated.ok) {
      nextQuarantined.set(scopeKey, validated.error);
      continue;
    }
    nextBuckets.set(scopeKey, {
      current: validated.params,
      past: [],
      future: [],
    });
  }

  bucketsByScope.clear();
  for (const [k, v] of nextBuckets.entries()) {
    bucketsByScope.set(k, v);
  }
  quarantinedByScope.clear();
  for (const [k, v] of nextQuarantined.entries()) {
    quarantinedByScope.set(k, v);
  }
}

function serializeStore(): string {
  const entries: Array<[string, CstParams]> = [];
  for (const [scopeKey, bucket] of bucketsByScope.entries()) {
    if (quarantinedByScope.has(scopeKey)) continue;
    entries.push([scopeKey, cloneCstParams(bucket.current)]);
  }
  const quarantinedEntries: Array<[string, string]> = [];
  for (const [scopeKey, reason] of quarantinedByScope.entries()) {
    quarantinedEntries.push([scopeKey, reason]);
  }
  return JSON.stringify({
    format: CST_STORAGE_FORMAT,
    version: CST_STORAGE_VERSION,
    entries,
    quarantinedEntries,
  });
}

interface RollbackPoint {
  readonly prevBuckets: Map<string, CstHistoryBucket>;
  readonly prevQuarantined: Map<string, string>;
  readonly prevReadOnlyCorrupted: boolean;
  readonly prevTopNotice: string | null;
  readonly prevRawPreserved: string | null;
  readonly prevStorageRaw: string | null;
  readonly hadStorageKey: boolean;
}

function captureRollbackPoint(storage: Storage | null): RollbackPoint {
  const prevBuckets = new Map<string, CstHistoryBucket>();
  for (const [k, b] of bucketsByScope.entries()) {
    prevBuckets.set(k, cloneBucket(b));
  }
  const prevQuarantined = new Map<string, string>(quarantinedByScope);
  let prevStorageRaw: string | null = null;
  let hadStorageKey = false;
  if (storage) {
    try {
      const existing = storage.getItem(CST_STORAGE_KEY);
      if (existing !== null) {
        hadStorageKey = true;
        prevStorageRaw = existing;
      }
    } catch {
      prevStorageRaw = rawPreservedOnLoad;
      hadStorageKey = rawPreservedOnLoad !== null;
    }
  }
  return {
    prevBuckets,
    prevQuarantined,
    prevReadOnlyCorrupted: readOnlyCacheCorrupted,
    prevTopNotice: topLevelRecoveryNotice,
    prevRawPreserved: rawPreservedOnLoad,
    prevStorageRaw,
    hadStorageKey,
  };
}

function applyRollback(storage: Storage | null, point: RollbackPoint): void {
  bucketsByScope.clear();
  for (const [k, b] of point.prevBuckets.entries()) {
    bucketsByScope.set(k, b);
  }
  quarantinedByScope.clear();
  for (const [k, v] of point.prevQuarantined.entries()) {
    quarantinedByScope.set(k, v);
  }
  readOnlyCacheCorrupted = point.prevReadOnlyCorrupted;
  topLevelRecoveryNotice = point.prevTopNotice;
  rawPreservedOnLoad = point.prevRawPreserved;

  if (storage) {
    try {
      if (point.hadStorageKey && point.prevStorageRaw !== null) {
        storage.setItem(CST_STORAGE_KEY, point.prevStorageRaw);
      } else {
        storage.removeItem(CST_STORAGE_KEY);
      }
    } catch {
      // Never crash during rollback if storage itself throws again.
    }
  }
}

function persistWithRollback(storage: Storage | null, point: RollbackPoint): CstStoreResult {
  if (!storage) {
    return { ok: true, error: null };
  }
  const serialized = serializeStore();
  const scan = scanStrictJson(serialized, {
    maxBytes: MAX_CST_STORAGE_BYTES,
    maxNodes: MAX_CST_STORAGE_NODES,
    maxDepth: MAX_CST_STORAGE_DEPTH,
    forbidReservedKeys: true,
  });
  if (!scan.ok) {
    applyRollback(storage, point);
    return {
      ok: false,
      error: `合算ストレージ上限を超えたため保存を取り消しました（${scan.error ?? "上限超過"}）`,
    };
  }
  try {
    storage.setItem(CST_STORAGE_KEY, serialized);
    const readBack = storage.getItem(CST_STORAGE_KEY);
    if (readBack !== serialized) {
      applyRollback(storage, point);
      return {
        ok: false,
        error: "保存結果の読み戻し検証に不一致が生じたため変更を取り消しました",
      };
    }
  } catch (err) {
    applyRollback(storage, point);
    return {
      ok: false,
      error: err instanceof Error ? `保存に失敗しました（${err.message}）` : "保存に失敗しました",
    };
  }
  return { ok: true, error: null };
}

// ---------------------------------------------------------------------------
// Public Store Actions
// ---------------------------------------------------------------------------

export function getCstScopeSnapshot(rawScopeKey?: string | null): CstScopeSnapshot {
  ensureHydrated();
  const scopeKey = normalizeCstScopeKey(rawScopeKey);
  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;

  const bucket = bucketsByScope.get(scopeKey);
  const params = bucket ? bucket.current : createDefaultCstParams();
  const quarantineReason = quarantinedByScope.get(scopeKey);
  const snapshot: CstScopeSnapshot = {
    scopeKey,
    params,
    canUndo: (bucket?.past.length ?? 0) > 0,
    canRedo: (bucket?.future.length ?? 0) > 0,
    historyCount: (bucket?.past.length ?? 0) + (bucket?.future.length ?? 0),
    quarantined: quarantineReason !== undefined,
    readOnlyCacheCorrupted,
    recoveryNotice: readOnlyCacheCorrupted
      ? topLevelRecoveryNotice
      : quarantineReason !== undefined
        ? `このクリップの色空間設定は異常データのため隔離されています（${quarantineReason}）。解除するまで通常保存を制限します。`
        : null,
  };
  snapshotCache.set(scopeKey, snapshot);
  return snapshot;
}

export function subscribeCstStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useCstScopeSnapshot(rawScopeKey?: string | null): CstScopeSnapshot {
  const scopeKey = normalizeCstScopeKey(rawScopeKey);
  return useSyncExternalStore(
    subscribeCstStore,
    () => getCstScopeSnapshot(scopeKey),
    () => getCstScopeSnapshot(scopeKey),
  );
}

export function commitCstParams(
  rawScopeKey: string | null | undefined,
  nextRaw: CstParams,
): CstStoreResult {
  ensureHydrated();
  const scopeKey = normalizeCstScopeKey(rawScopeKey);
  if (readOnlyCacheCorrupted) {
    return {
      ok: false,
      error: "保存データが読取専用保護中のため変更できません。先に初期化解除してください",
    };
  }
  if (quarantinedByScope.has(scopeKey)) {
    return {
      ok: false,
      error: "このクリップは隔離保護中のため変更できません。先に隔離を解除してください",
    };
  }
  const validated = validateCstParams(nextRaw);
  if (!validated.ok) {
    return { ok: false, error: validated.error };
  }
  const prevBucket = getOrCreateBucket(scopeKey);
  if (cstParamsEqual(prevBucket.current, validated.params)) {
    return { ok: true, error: null };
  }

  const storage = getSafeStorage();
  const point = captureRollbackPoint(storage);
  const nextPast = [...prevBucket.past, cloneCstParams(prevBucket.current)].slice(-MAX_CST_HISTORY);
  bucketsByScope.set(scopeKey, {
    current: validated.params,
    past: nextPast,
    future: [],
  });
  const res = persistWithRollback(storage, point);
  if (!res.ok) {
    emit();
    return res;
  }
  emit();
  return { ok: true, error: null };
}

export function undoCstParams(rawScopeKey: string | null | undefined): CstStoreResult {
  ensureHydrated();
  const scopeKey = normalizeCstScopeKey(rawScopeKey);
  if (readOnlyCacheCorrupted || quarantinedByScope.has(scopeKey)) {
    return { ok: false, error: "保護状態のため元に戻せません" };
  }
  const bucket = bucketsByScope.get(scopeKey);
  if (!bucket || bucket.past.length === 0) {
    return { ok: false, error: "元に戻す履歴がありません" };
  }
  const storage = getSafeStorage();
  const point = captureRollbackPoint(storage);
  const nextPast = bucket.past.slice(0, -1);
  const restored = bucket.past[bucket.past.length - 1];
  bucketsByScope.set(scopeKey, {
    current: cloneCstParams(restored),
    past: nextPast,
    future: [cloneCstParams(bucket.current), ...bucket.future].slice(0, MAX_CST_HISTORY),
  });
  const res = persistWithRollback(storage, point);
  if (!res.ok) {
    emit();
    return res;
  }
  emit();
  return { ok: true, error: null };
}

export function redoCstParams(rawScopeKey: string | null | undefined): CstStoreResult {
  ensureHydrated();
  const scopeKey = normalizeCstScopeKey(rawScopeKey);
  if (readOnlyCacheCorrupted || quarantinedByScope.has(scopeKey)) {
    return { ok: false, error: "保護状態のためやり直せません" };
  }
  const bucket = bucketsByScope.get(scopeKey);
  if (!bucket || bucket.future.length === 0) {
    return { ok: false, error: "やり直す履歴がありません" };
  }
  const storage = getSafeStorage();
  const point = captureRollbackPoint(storage);
  const [restored, ...restFuture] = bucket.future;
  bucketsByScope.set(scopeKey, {
    current: cloneCstParams(restored),
    past: [...bucket.past, cloneCstParams(bucket.current)].slice(-MAX_CST_HISTORY),
    future: restFuture,
  });
  const res = persistWithRollback(storage, point);
  if (!res.ok) {
    emit();
    return res;
  }
  emit();
  return { ok: true, error: null };
}

export function clearCstScopeQuarantine(rawScopeKey: string | null | undefined): CstStoreResult {
  ensureHydrated();
  const scopeKey = normalizeCstScopeKey(rawScopeKey);
  if (readOnlyCacheCorrupted) {
    return { ok: false, error: "全体破損の読取専用保護中のため個別隔離を解除できません" };
  }
  const storage = getSafeStorage();
  const point = captureRollbackPoint(storage);
  quarantinedByScope.delete(scopeKey);
  bucketsByScope.set(scopeKey, {
    current: createDefaultCstParams(),
    past: [],
    future: [],
  });
  const res = persistWithRollback(storage, point);
  if (!res.ok) {
    emit();
    return res;
  }
  emit();
  return { ok: true, error: null };
}

export function clearCstTopLevelCorruption(): CstStoreResult {
  ensureHydrated();
  const storage = getSafeStorage();
  const point = captureRollbackPoint(storage);
  readOnlyCacheCorrupted = false;
  topLevelRecoveryNotice = null;
  rawPreservedOnLoad = null;
  bucketsByScope.clear();
  quarantinedByScope.clear();
  const res = persistWithRollback(storage, point);
  if (!res.ok) {
    emit();
    return res;
  }
  emit();
  return { ok: true, error: null };
}

// ---------------------------------------------------------------------------
// Strict Pack JSON Parser (for Import Confirmation Modal)
// ---------------------------------------------------------------------------

const ALLOWED_PACK_KEYS = new Set(["format", "version", "previewNotice", "scopeKey", "params"]);

export function parseCstImportPackJson(
  raw: string,
): { ok: true; params: CstParams } | { ok: false; error: string } {
  const scan = scanStrictJson(raw, {
    maxBytes: MAX_CST_PACK_BYTES,
    maxNodes: MAX_CST_PACK_NODES,
    maxDepth: MAX_CST_JSON_DEPTH,
    forbidReservedKeys: true,
  });
  if (!scan.ok) return { ok: false, error: scan.error ?? "JSON 検証に失敗しました" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "JSON 構文の解析に失敗しました" };
  }
  if (!isPlainRecord(parsed)) {
    return { ok: false, error: "トップレベルは JSON オブジェクトである必要があります" };
  }
  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_PACK_KEYS.has(key)) {
      return { ok: false, error: `未知のトップレベルキー "${key}" が含まれています` };
    }
  }
  if (parsed.format !== CST_PACK_FORMAT) {
    return { ok: false, error: `非対応のフォーマット形式です（期待値: ${CST_PACK_FORMAT}）` };
  }
  if (parsed.version !== CST_PACK_VERSION) {
    return { ok: false, error: `非対応のバージョンです（期待値: ${CST_PACK_VERSION}）` };
  }
  if (Object.hasOwn(parsed, "previewNotice") && parsed.previewNotice !== CST_PREVIEW_NOTICE) {
    // Allow string previewNotice check cleanly while ensuring type safety
    if (typeof parsed.previewNotice !== "string") {
      return { ok: false, error: "previewNotice は文字列で指定してください" };
    }
  }
  if (Object.hasOwn(parsed, "scopeKey") && typeof parsed.scopeKey !== "string") {
    return { ok: false, error: "scopeKey は文字列で指定してください" };
  }
  if (!Object.hasOwn(parsed, "params")) {
    return { ok: false, error: "params オブジェクトが不足しています" };
  }
  const validated = validateCstParams(parsed.params);
  if (!validated.ok) return { ok: false, error: validated.error };
  return { ok: true, params: validated.params };
}

/**
 * Resets in-memory store state exclusively for isolated scenario tests.
 */
export function __resetCstStoreForTests(): void {
  hydrated = false;
  readOnlyCacheCorrupted = false;
  topLevelRecoveryNotice = null;
  rawPreservedOnLoad = null;
  bucketsByScope.clear();
  quarantinedByScope.clear();
  snapshotCache.clear();
}
