/**
 * Scope-isolated persistence store for Variable Tempo & Beat Grid Studio (Issue #1331).
 *
 * Security & durability contracts:
 * - Internal memory uses `Map` and serialized records use `Object.create(null)` + `Object.hasOwn`.
 * - Storage encodes scopes and quarantined entries as **entry arrays** (`[{ scopeKey, params }]`
 *   and `[{ scopeKey, raw }]`) so ALL 6 polluted keys (`__proto__`, `constructor`, `prototype`,
 *   `toString`, `hasOwnProperty`, `valueOf`) round-trip cleanly across save -> rehydrate
 *   with ZERO `Object.prototype` pollution and ZERO JSON object-key conflicts.
 * - Unhydrated / SSR / `SecurityError` safety (`if (!storage) return;` BEFORE `hydrated = true`).
 * - Read-only hydration (zero `localStorage.setItem` calls during render or initial load,
 *   even when stored data is corrupted or quarantined).
 * - Strict separation between single pack limits (1 MiB / 10,000 AST nodes / depth 16)
 *   and combined storage limits (4 MiB / 100,000 AST nodes / depth 16, INCLUDING quarantined).
 * - Top-level corruption (`readOnlyCacheCorrupted`) preserves raw bytes non-destructively and
 *   blocks ALL normal mutations (no "fake success" in-memory drift).
 * - Per-scope corruption isolates ONLY the broken scope in `quarantined` while keeping healthy
 *   sibling scopes readable/writable and preserving `quarantined` across sibling saves.
 * - Full 3-point rollback (memory + Undo/Redo history + storage) on ALL persistence write paths
 *   (commit, import, quarantine clear, top-level corruption clear).
 */

import { useSyncExternalStore } from "react";
import {
  cloneTempoParams,
  createDefaultTempoParams,
  MAX_TEMPO_JSON_DEPTH,
  MAX_TEMPO_PACK_BYTES,
  MAX_TEMPO_PACK_NODES,
  scanStrictJson,
  TEMPO_SIMULATION_LABEL,
  type TempoBeatGridParams,
  tempoParamsEqual,
  validateTempoParams,
} from "./tempoBeatGridEngine";

export { MAX_TEMPO_JSON_DEPTH, MAX_TEMPO_PACK_BYTES, MAX_TEMPO_PACK_NODES };

export const TEMPO_STORAGE_KEY = "shitateya.timeline.tempoBeatGrid.v1";
export const TEMPO_PACK_FORMAT = "shitateya-tempo-beat-grid-pack";
export const TEMPO_PACK_VERSION = 1;
export const MAX_TEMPO_HISTORY = 50;

export const MAX_TEMPO_STORAGE_BYTES = 4_194_304; // 4 MiB UTF-8
export const MAX_TEMPO_STORAGE_NODES = 100_000; // JSON AST nodes
export const MAX_TEMPO_STORAGE_DEPTH = 16;

export interface TempoStoreResult {
  readonly ok: boolean;
  readonly error: string | null;
}

export interface TempoHistoryBucket {
  readonly current: TempoBeatGridParams;
  readonly past: readonly TempoBeatGridParams[];
  readonly future: readonly TempoBeatGridParams[];
}

export interface TempoScopeSnapshot {
  readonly scopeKey: string;
  readonly params: TempoBeatGridParams;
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
  "notice",
  "scopeKey",
  "exportedAt",
  "params",
]);
const ALLOWED_STORAGE_KEYS = new Set(["version", "scopes", "quarantined"]);
const ALLOWED_SCOPE_ENTRY_KEYS = new Set(["scopeKey", "params"]);
const ALLOWED_QUARANTINE_ENTRY_KEYS = new Set(["scopeKey", "raw"]);

export function normalizeTempoScopeKey(input?: string | null): string {
  if (typeof input !== "string") return "__default__";
  const trimmed = input.trim();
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

const buckets = new Map<string, TempoHistoryBucket>();
const quarantinedEntries = new Map<string, unknown>();
const listeners = new Set<() => void>();
const snapshotCache = new Map<string, TempoScopeSnapshot>();

function invalidateSnapshots(): void {
  snapshotCache.clear();
}

function notify(): void {
  invalidateSnapshots();
  for (const listener of listeners) {
    listener();
  }
}

function getOrCreateBucket(scopeKey: string): TempoHistoryBucket {
  const existing = buckets.get(scopeKey);
  if (existing) return existing;
  const created: TempoHistoryBucket = {
    current: createDefaultTempoParams(),
    past: [],
    future: [],
  };
  buckets.set(scopeKey, created);
  return created;
}

function cloneBucketsMap(): Map<string, TempoHistoryBucket> {
  const copy = new Map<string, TempoHistoryBucket>();
  for (const [k, b] of buckets.entries()) {
    copy.set(k, {
      current: cloneTempoParams(b.current),
      past: b.past.map(cloneTempoParams),
      future: b.future.map(cloneTempoParams),
    });
  }
  return copy;
}

function restoreBucketsMap(prev: Map<string, TempoHistoryBucket>): void {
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

function markTopLevelCorrupted(notice: string): void {
  readOnlyCacheCorrupted = true;
  topLevelRecoveryNotice = notice;
  invalidateSnapshots();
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
    raw = storage.getItem(TEMPO_STORAGE_KEY);
  } catch {
    return false;
  }

  hydrated = true;
  rawPreservedOnLoad = raw;

  if (raw === null || raw.length === 0) {
    return true;
  }

  const scan = scanStrictJson(raw, {
    maxBytes: MAX_TEMPO_STORAGE_BYTES,
    maxNodes: MAX_TEMPO_STORAGE_NODES,
    maxDepth: MAX_TEMPO_STORAGE_DEPTH,
    allowQuarantinedKey: false,
  });
  if (!scan.ok) {
    markTopLevelCorrupted(
      `保存データが破損しているため読取専用で保護しています（${scan.error ?? "形式不正"}）。明示的に解除するまで通常保存を停止します。`,
    );
    return true;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    markTopLevelCorrupted(
      "保存データの解析に失敗したため読取専用で保護しています。明示的に解除するまで通常保存を停止します。",
    );
    return true;
  }

  if (!isPlainRecord(parsed)) {
    markTopLevelCorrupted(
      "保存データの構造が不正なため読取専用で保護しています。明示的に解除するまで通常保存を停止します。",
    );
    return true;
  }

  for (const key of Object.keys(parsed)) {
    if (!ALLOWED_STORAGE_KEYS.has(key)) {
      markTopLevelCorrupted(
        "保存データに未知のトップレベル項目が含まれるため読取専用で保護しています。",
      );
      return true;
    }
  }

  if (
    parsed.version !== TEMPO_PACK_VERSION ||
    !Array.isArray(parsed.scopes) ||
    (Object.hasOwn(parsed, "quarantined") && !Array.isArray(parsed.quarantined))
  ) {
    markTopLevelCorrupted("保存データのバージョンまたは形式が不正なため読取専用で保護しています。");
    return true;
  }

  // Load quarantined entries first
  if (Array.isArray(parsed.quarantined)) {
    for (const entry of parsed.quarantined) {
      if (!isPlainRecord(entry)) {
        markTopLevelCorrupted("隔離データエントリが不正なため読取専用で保護しています。");
        return true;
      }
      for (const k of Object.keys(entry)) {
        if (!ALLOWED_QUARANTINE_ENTRY_KEYS.has(k)) {
          markTopLevelCorrupted("隔離データに未知の項目が含まれるため読取専用で保護しています。");
          return true;
        }
      }
      if (
        !Object.hasOwn(entry, "scopeKey") ||
        typeof entry.scopeKey !== "string" ||
        entry.scopeKey.length === 0
      ) {
        markTopLevelCorrupted("隔離データのスコープ識別子が不正なため読取専用で保護しています。");
        return true;
      }
      quarantinedEntries.set(normalizeTempoScopeKey(entry.scopeKey), entry.raw);
    }
  }

  // Load scope entries (per-scope validation isolates ONLY broken scopes)
  for (const entry of parsed.scopes) {
    if (!isPlainRecord(entry)) {
      markTopLevelCorrupted("スコープ配列に不正なエントリが含まれるため読取専用で保護しています。");
      return true;
    }
    for (const k of Object.keys(entry)) {
      if (!ALLOWED_SCOPE_ENTRY_KEYS.has(k)) {
        markTopLevelCorrupted("スコープ配列に未知の項目が含まれるため読取専用で保護しています。");
        return true;
      }
    }
    if (
      !Object.hasOwn(entry, "scopeKey") ||
      typeof entry.scopeKey !== "string" ||
      entry.scopeKey.length === 0
    ) {
      markTopLevelCorrupted("スコープ配列に無効な識別子が含まれるため読取専用で保護しています。");
      return true;
    }
    const scopeKey = normalizeTempoScopeKey(entry.scopeKey);
    const check = validateTempoParams(entry.params);
    if (check.ok && check.value) {
      if (!quarantinedEntries.has(scopeKey)) {
        buckets.set(scopeKey, {
          current: cloneTempoParams(check.value),
          past: [],
          future: [],
        });
      }
    } else {
      quarantinedEntries.set(scopeKey, entry.params);
    }
  }

  invalidateSnapshots();
  return true;
}

function serializePayload(): string {
  const scopesArr: Array<{ scopeKey: string; params: TempoBeatGridParams }> = [];
  for (const [k, b] of buckets.entries()) {
    if (quarantinedEntries.has(k)) continue;
    scopesArr.push({ scopeKey: k, params: cloneTempoParams(b.current) });
  }
  const quarantinedArr: Array<{ scopeKey: string; raw: unknown }> = [];
  for (const [k, v] of quarantinedEntries.entries()) {
    quarantinedArr.push({ scopeKey: k, raw: v });
  }
  return JSON.stringify({
    version: TEMPO_PACK_VERSION,
    scopes: scopesArr,
    quarantined: quarantinedArr,
  });
}

function persistWithRollback(
  prevBuckets: Map<string, TempoHistoryBucket>,
  prevQuarantine: Map<string, unknown>,
  prevReadOnly: boolean,
  prevTopNotice: string | null,
  prevRawOnLoad: string | null,
  mode: "normal" | "clearTopLevel",
): TempoStoreResult {
  const restoreMemory = () => {
    restoreBucketsMap(prevBuckets);
    restoreQuarantineMap(prevQuarantine);
    readOnlyCacheCorrupted = prevReadOnly;
    topLevelRecoveryNotice = prevTopNotice;
    rawPreservedOnLoad = prevRawOnLoad;
    invalidateSnapshots();
  };

  const storage = getSafeStorage();
  if (!storage) {
    restoreMemory();
    return { ok: false, error: "ブラウザ保存領域を利用できないため変更を取り消しました。" };
  }

  let prevRaw: string | null;
  try {
    prevRaw = storage.getItem(TEMPO_STORAGE_KEY);
  } catch {
    restoreMemory();
    return { ok: false, error: "保存領域の読み取りに失敗したため変更を取り消しました。" };
  }

  const serialized = serializePayload();
  const scan = scanStrictJson(serialized, {
    maxBytes: MAX_TEMPO_STORAGE_BYTES,
    maxNodes: MAX_TEMPO_STORAGE_NODES,
    maxDepth: MAX_TEMPO_STORAGE_DEPTH,
    allowQuarantinedKey: false,
  });
  if (!scan.ok) {
    restoreMemory();
    return {
      ok: false,
      error: `合算ストレージ上限を超過したため保存を中止しました（${scan.error ?? "上限超過"}）。`,
    };
  }

  const rollbackStorage = () => {
    try {
      if (prevRaw === null) {
        storage.removeItem(TEMPO_STORAGE_KEY);
      } else {
        storage.setItem(TEMPO_STORAGE_KEY, prevRaw);
      }
    } catch {
      // Safe no-throw fallback during rollback
    }
  };

  try {
    storage.setItem(TEMPO_STORAGE_KEY, serialized);
    const readback = storage.getItem(TEMPO_STORAGE_KEY);
    if (readback !== serialized) {
      rollbackStorage();
      restoreMemory();
      return {
        ok: false,
        error: "保存結果の読み戻し検証に失敗したため全変更をロールバックしました。",
      };
    }
    if (mode === "clearTopLevel") {
      rawPreservedOnLoad = serialized;
    }
    return { ok: true, error: null };
  } catch {
    rollbackStorage();
    restoreMemory();
    return {
      ok: false,
      error:
        "保存領域への書き込みに失敗したため全変更をロールバックしました（容量不足等の可能性）。",
    };
  }
}

// ---------------------------------------------------------------------------
// Public snapshot / subscription API (`useSyncExternalStore`)
// ---------------------------------------------------------------------------

export function getTempoScopeSnapshot(rawScopeKey?: string | null): TempoScopeSnapshot {
  const scopeKey = normalizeTempoScopeKey(rawScopeKey);
  hydrateFromStorage();

  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;

  const bucket = buckets.get(scopeKey);
  const current = bucket ? bucket.current : createDefaultTempoParams();
  const isQuarantined = quarantinedEntries.has(scopeKey);
  const recoveryNotice = readOnlyCacheCorrupted
    ? topLevelRecoveryNotice
    : isQuarantined
      ? "このスコープの保存データが破損しているため隔離・読取専用保護中です。明示的に解除するまで通常編集・保存を停止します。"
      : null;

  const snap: TempoScopeSnapshot = {
    scopeKey,
    params: current,
    canUndo: bucket ? bucket.past.length > 0 : false,
    canRedo: bucket ? bucket.future.length > 0 : false,
    historyCount: bucket ? bucket.past.length : 0,
    quarantined: isQuarantined,
    readOnlyCacheCorrupted,
    recoveryNotice,
  };
  snapshotCache.set(scopeKey, snap);
  return snap;
}

export function subscribeTempoStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTempoScopeSnapshot(rawScopeKey?: string | null): TempoScopeSnapshot {
  const scopeKey = normalizeTempoScopeKey(rawScopeKey);
  return useSyncExternalStore(
    subscribeTempoStore,
    () => getTempoScopeSnapshot(scopeKey),
    () => getTempoScopeSnapshot(scopeKey),
  );
}

// ---------------------------------------------------------------------------
// Public mutations (blocked during corruption/quarantine, 3-point rollback)
// ---------------------------------------------------------------------------

function checkWritableScope(scopeKey: string): TempoStoreResult | null {
  if (readOnlyCacheCorrupted) {
    return {
      ok: false,
      error: "保存データが破損保護中のため変更できません。先に破損保護を明示解除してください。",
    };
  }
  if (quarantinedEntries.has(scopeKey)) {
    return {
      ok: false,
      error:
        "このスコープは隔離・読取専用保護中のため変更できません。先に隔離を明示解除してください。",
    };
  }
  return null;
}

export const tempoBeatGridStoreActions = {
  commit(
    rawScopeKey: string | null | undefined,
    nextParams: TempoBeatGridParams,
  ): TempoStoreResult {
    const scopeKey = normalizeTempoScopeKey(rawScopeKey);
    if (!hydrateFromStorage()) {
      return { ok: false, error: "ブラウザ保存領域を利用できないため変更を保存できません。" };
    }
    const blocked = checkWritableScope(scopeKey);
    if (blocked) return blocked;

    const check = validateTempoParams(nextParams);
    if (!check.ok || !check.value) {
      return { ok: false, error: check.error ?? "パラメータが不正です。" };
    }
    const existing = getOrCreateBucket(scopeKey);
    if (tempoParamsEqual(existing.current, check.value)) {
      return { ok: true, error: null };
    }

    const prevBuckets = cloneBucketsMap();
    const prevQuarantine = cloneQuarantineMap();
    const prevReadOnly = readOnlyCacheCorrupted;
    const prevTopNotice = topLevelRecoveryNotice;
    const prevRawOnLoad = rawPreservedOnLoad;

    const nextPast = [...existing.past, cloneTempoParams(existing.current)].slice(
      -MAX_TEMPO_HISTORY,
    );
    buckets.set(scopeKey, {
      current: cloneTempoParams(check.value),
      past: nextPast,
      future: [],
    });
    const res = persistWithRollback(
      prevBuckets,
      prevQuarantine,
      prevReadOnly,
      prevTopNotice,
      prevRawOnLoad,
      "normal",
    );
    if (res.ok) notify();
    return res;
  },

  undo(rawScopeKey: string | null | undefined): TempoStoreResult {
    const scopeKey = normalizeTempoScopeKey(rawScopeKey);
    if (!hydrateFromStorage()) {
      return { ok: false, error: "ブラウザ保存領域を利用できないため元に戻せません。" };
    }
    const blocked = checkWritableScope(scopeKey);
    if (blocked) return blocked;

    const existing = buckets.get(scopeKey);
    if (!existing || existing.past.length === 0) {
      return { ok: false, error: "元に戻せる履歴がありません。" };
    }
    const prevBuckets = cloneBucketsMap();
    const prevQuarantine = cloneQuarantineMap();
    const prevReadOnly = readOnlyCacheCorrupted;
    const prevTopNotice = topLevelRecoveryNotice;
    const prevRawOnLoad = rawPreservedOnLoad;

    const previous = existing.past[existing.past.length - 1];
    buckets.set(scopeKey, {
      current: cloneTempoParams(previous),
      past: existing.past.slice(0, -1),
      future: [cloneTempoParams(existing.current), ...existing.future].slice(0, MAX_TEMPO_HISTORY),
    });
    const res = persistWithRollback(
      prevBuckets,
      prevQuarantine,
      prevReadOnly,
      prevTopNotice,
      prevRawOnLoad,
      "normal",
    );
    if (res.ok) notify();
    return res;
  },

  redo(rawScopeKey: string | null | undefined): TempoStoreResult {
    const scopeKey = normalizeTempoScopeKey(rawScopeKey);
    if (!hydrateFromStorage()) {
      return { ok: false, error: "ブラウザ保存領域を利用できないためやり直せません。" };
    }
    const blocked = checkWritableScope(scopeKey);
    if (blocked) return blocked;

    const existing = buckets.get(scopeKey);
    if (!existing || existing.future.length === 0) {
      return { ok: false, error: "やり直せる履歴がありません。" };
    }
    const prevBuckets = cloneBucketsMap();
    const prevQuarantine = cloneQuarantineMap();
    const prevReadOnly = readOnlyCacheCorrupted;
    const prevTopNotice = topLevelRecoveryNotice;
    const prevRawOnLoad = rawPreservedOnLoad;

    const next = existing.future[0];
    buckets.set(scopeKey, {
      current: cloneTempoParams(next),
      past: [...existing.past, cloneTempoParams(existing.current)].slice(-MAX_TEMPO_HISTORY),
      future: existing.future.slice(1),
    });
    const res = persistWithRollback(
      prevBuckets,
      prevQuarantine,
      prevReadOnly,
      prevTopNotice,
      prevRawOnLoad,
      "normal",
    );
    if (res.ok) notify();
    return res;
  },

  clearQuarantine(rawScopeKey: string | null | undefined): TempoStoreResult {
    const scopeKey = normalizeTempoScopeKey(rawScopeKey);
    if (!hydrateFromStorage()) {
      return { ok: false, error: "ブラウザ保存領域を利用できないため隔離を解除できません。" };
    }
    if (readOnlyCacheCorrupted) {
      return {
        ok: false,
        error: "保存データ全体が破損保護中です。全体の破損解除を実行してください。",
      };
    }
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
      current: createDefaultTempoParams(),
      past: [],
      future: [],
    });
    const res = persistWithRollback(
      prevBuckets,
      prevQuarantine,
      prevReadOnly,
      prevTopNotice,
      prevRawOnLoad,
      "normal",
    );
    if (res.ok) notify();
    return res;
  },

  clearTopLevelCorruption(): TempoStoreResult {
    if (!hydrateFromStorage()) {
      return { ok: false, error: "ブラウザ保存領域を利用できないため破損保護を解除できません。" };
    }
    if (!readOnlyCacheCorrupted) {
      return { ok: true, error: null };
    }

    const prevBuckets = cloneBucketsMap();
    const prevQuarantine = cloneQuarantineMap();
    const prevReadOnly = readOnlyCacheCorrupted;
    const prevTopNotice = topLevelRecoveryNotice;
    const prevRawOnLoad = rawPreservedOnLoad;

    buckets.clear();
    quarantinedEntries.clear();
    readOnlyCacheCorrupted = false;
    topLevelRecoveryNotice = null;

    const res = persistWithRollback(
      prevBuckets,
      prevQuarantine,
      prevReadOnly,
      prevTopNotice,
      prevRawOnLoad,
      "clearTopLevel",
    );
    if (res.ok) notify();
    return res;
  },

  exportPackJson(rawScopeKey?: string | null): string {
    const scopeKey = normalizeTempoScopeKey(rawScopeKey);
    const snap = getTempoScopeSnapshot(scopeKey);
    return JSON.stringify(
      {
        format: TEMPO_PACK_FORMAT,
        version: TEMPO_PACK_VERSION,
        notice: TEMPO_SIMULATION_LABEL,
        scopeKey: snap.scopeKey,
        exportedAt: "deterministic",
        params: cloneTempoParams(snap.params),
      },
      null,
      2,
    );
  },

  parseAndValidatePackJson(rawJson: string): {
    readonly ok: boolean;
    readonly params: TempoBeatGridParams | null;
    readonly error: string | null;
  } {
    const scan = scanStrictJson(rawJson, {
      maxBytes: MAX_TEMPO_PACK_BYTES,
      maxNodes: MAX_TEMPO_PACK_NODES,
      maxDepth: MAX_TEMPO_JSON_DEPTH,
      allowQuarantinedKey: false,
    });
    if (!scan.ok) {
      return { ok: false, params: null, error: scan.error ?? "JSON の検証に失敗しました。" };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawJson);
    } catch {
      return { ok: false, params: null, error: "JSON の構文解析に失敗しました。" };
    }
    if (!isPlainRecord(parsed)) {
      return { ok: false, params: null, error: "パック形式がオブジェクトではありません。" };
    }
    for (const k of Object.keys(parsed)) {
      if (!ALLOWED_PACK_KEYS.has(k)) {
        return {
          ok: false,
          params: null,
          error: `未知のトップレベル項目 (${k}) が含まれています。`,
        };
      }
    }
    if (parsed.format !== TEMPO_PACK_FORMAT) {
      return { ok: false, params: null, error: "未対応のフォーマット識別子です。" };
    }
    if (parsed.version !== TEMPO_PACK_VERSION) {
      return { ok: false, params: null, error: "未対応のバージョンです。" };
    }
    if (!Object.hasOwn(parsed, "params")) {
      return { ok: false, params: null, error: "必須項目 (params) が不足しています。" };
    }
    if (Object.hasOwn(parsed, "notice") && typeof parsed.notice !== "string") {
      return { ok: false, params: null, error: "notice 項目が文字列ではありません。" };
    }
    if (Object.hasOwn(parsed, "scopeKey") && typeof parsed.scopeKey !== "string") {
      return { ok: false, params: null, error: "scopeKey 項目が文字列ではありません。" };
    }
    if (Object.hasOwn(parsed, "exportedAt") && typeof parsed.exportedAt !== "string") {
      return { ok: false, params: null, error: "exportedAt 項目が文字列ではありません。" };
    }
    const validated = validateTempoParams(parsed.params);
    if (!validated.ok || !validated.value) {
      return { ok: false, params: null, error: validated.error ?? "設定値が不正です。" };
    }
    return { ok: true, params: validated.value, error: null };
  },

  resetForTesting(options?: { clearStorage?: boolean }): void {
    hydrated = false;
    readOnlyCacheCorrupted = false;
    topLevelRecoveryNotice = null;
    rawPreservedOnLoad = null;
    buckets.clear();
    quarantinedEntries.clear();
    snapshotCache.clear();
    if (options?.clearStorage) {
      const storage = getSafeStorage();
      if (storage) {
        try {
          storage.removeItem(TEMPO_STORAGE_KEY);
        } catch {
          // ignore
        }
      }
    }
  },
};
