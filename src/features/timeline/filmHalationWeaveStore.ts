/**
 * Project/scope-isolated localStorage persistence store for Film Halation & Gate Weave Studio (Issue #1377).
 *
 * Durability & security contracts:
 * - Reversible tagged scopeKey encoding (`p=` / `t=` / `c=` / `k=` via `encodeURIComponent` + `|`).
 * - Read-only `hydrateFromStorage`: ZERO `setItem` / `removeItem` calls during mount or collapsed render.
 * - Restores quarantined scopes non-destructively across reloads; cleared only via explicit confirmation.
 * - SSR & `SecurityError` safe (never transitions `hydrated = true` when storage unavailable or unreadable).
 * - Entry-array serialization safely round-trips all 6 polluted keys as scopeKey STRING values.
 * - Pre-write combined 4 MiB UTF-8 byte limit AND 100,000 node limit AND depth 16 check.
 * - Full 3-point rollback (memory + 50-step Undo/Redo + storage + `lastError` + `corruptedRawCache`)
 *   across ALL write paths including `clearTopLevelCorruption()` silent readback mismatch.
 */

import { useSyncExternalStore } from "react";
import {
  areFilmHalationConfigsEqual,
  cloneFilmHalationConfig,
  createDefaultFilmHalationConfig,
  FILM_HALATION_PRESETS,
  FILM_MAX_STORAGE_BYTES,
  FILM_MAX_STORAGE_DEPTH,
  FILM_MAX_STORAGE_NODES,
  type FilmHalationPresetId,
  type FilmHalationWeaveConfig,
  importFilmHalationPackJson,
  scanStrictJson,
  utf8ByteLength,
  validateFilmHalationConfig,
} from "./filmHalationWeaveEngine";

export const FILM_HALATION_STORAGE_KEY = "shitateya.timeline.filmHalationWeave.v1";
export const FILM_HALATION_STORAGE_VERSION = 1;
export const FILM_HALATION_MAX_HISTORY = 50;

export interface FilmHalationScopeParts {
  readonly scopeKey?: string;
  readonly projectId?: string;
  readonly trackId?: string;
  readonly clipId?: string;
}

interface QuarantinedScope {
  readonly raw: unknown;
  readonly reason: string;
}

interface ScopeBucket {
  config: FilmHalationWeaveConfig;
  updatedAt: string;
  undoStack: FilmHalationWeaveConfig[];
  redoStack: FilmHalationWeaveConfig[];
  quarantined: QuarantinedScope | null;
}

export interface FilmHalationStoreSnapshot {
  readonly scopeKey: string;
  readonly projectId: string;
  readonly config: FilmHalationWeaveConfig;
  readonly updatedAt: string;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly quarantineReason: string | null;
  readonly storageCorrupted: boolean;
  readonly lastError: string | null;
}

export interface FilmHalationActionResult {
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

/**
 * Parses `clipScopeKey` from `FilmLookPanel`:
 * - 3-element JSON array `[projectScopeId, trackId, clipId]` -> extracts tagged `p=...`, `t=...`, `c=...`
 * - plain string -> `k=<encoded>`
 * - null / empty -> `"__default__"`
 */
export function extractProjectIdFromClipScope(clipScopeKey?: string | null): string {
  if (typeof clipScopeKey !== "string" || clipScopeKey.trim().length === 0) {
    return "__default__";
  }
  const trimmed = clipScopeKey.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.length === 3 && typeof parsed[0] === "string") {
        const proj = parsed[0].trim();
        return proj.length > 0 ? proj.slice(0, 128) : "__default__";
      }
    } catch {
      // fall through
    }
  }
  return "__default__";
}

export function normalizeFilmHalationScopeKey(
  input?: string | FilmHalationScopeParts | null,
): string {
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (trimmed.length === 0) return "__default__";
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed) && parsed.length === 3) {
          const p = typeof parsed[0] === "string" ? parsed[0].trim() : "";
          const t = typeof parsed[1] === "string" ? parsed[1].trim() : "";
          const c = typeof parsed[2] === "string" ? parsed[2].trim() : "";
          const parts: string[] = [];
          if (p.length > 0) parts.push(`p=${encodeURIComponent(p.slice(0, 128))}`);
          if (t.length > 0) parts.push(`t=${encodeURIComponent(t.slice(0, 128))}`);
          if (c.length > 0) parts.push(`c=${encodeURIComponent(c.slice(0, 128))}`);
          if (parts.length > 0) return parts.join("|").slice(0, 256);
        }
      } catch {
        // fall through
      }
    }
    if (
      trimmed === "__default__" ||
      trimmed.startsWith("p=") ||
      trimmed.startsWith("k=") ||
      trimmed.startsWith("t=") ||
      trimmed.startsWith("c=")
    ) {
      return trimmed.slice(0, 256);
    }
    return `k=${encodeURIComponent(trimmed.slice(0, 200))}`.slice(0, 256);
  }
  if (!input) return "__default__";
  if (typeof input.scopeKey === "string" && input.scopeKey.trim().length > 0) {
    return normalizeFilmHalationScopeKey(input.scopeKey);
  }
  const parts: string[] = [];
  if (typeof input.projectId === "string" && input.projectId.trim().length > 0) {
    parts.push(`p=${encodeURIComponent(input.projectId.trim().slice(0, 128))}`);
  }
  if (typeof input.trackId === "string" && input.trackId.trim().length > 0) {
    parts.push(`t=${encodeURIComponent(input.trackId.trim().slice(0, 128))}`);
  }
  if (typeof input.clipId === "string" && input.clipId.trim().length > 0) {
    parts.push(`c=${encodeURIComponent(input.clipId.trim().slice(0, 128))}`);
  }
  return parts.length > 0 ? parts.join("|").slice(0, 256) : "__default__";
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
let snapshotCache = new Map<string, FilmHalationStoreSnapshot>();
const listeners = new Set<() => void>();

function createEmptyBucket(): ScopeBucket {
  return {
    config: createDefaultFilmHalationConfig(),
    updatedAt: DEFAULT_UPDATED_AT,
    undoStack: [],
    redoStack: [],
    quarantined: null,
  };
}

function cloneBucket(src: ScopeBucket): ScopeBucket {
  return {
    config: cloneFilmHalationConfig(src.config),
    updatedAt: src.updatedAt,
    undoStack: src.undoStack.map(cloneFilmHalationConfig),
    redoStack: src.redoStack.map(cloneFilmHalationConfig),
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
    const raw = storage.getItem(FILM_HALATION_STORAGE_KEY);
    return { ok: true, raw: typeof raw === "string" ? raw : null };
  } catch {
    return { ok: false };
  }
}

function serializeBuckets(src: Map<string, ScopeBucket>): string {
  const scopes: Array<{
    readonly scopeKey: string;
    readonly config: FilmHalationWeaveConfig;
    readonly updatedAt: string;
  }> = [];
  const quarantined: Array<{
    readonly scopeKey: string;
    readonly raw: unknown;
    readonly reason: string;
  }> = [];

  for (const [scopeKey, bucket] of src.entries()) {
    if (bucket.quarantined) {
      const qEntry = Object.create(null) as Record<string, unknown>;
      qEntry.scopeKey = scopeKey;
      qEntry.raw = bucket.quarantined.raw;
      qEntry.reason = bucket.quarantined.reason;
      quarantined.push(qEntry as { scopeKey: string; raw: unknown; reason: string });
    } else {
      const sEntry = Object.create(null) as Record<string, unknown>;
      sEntry.scopeKey = scopeKey;
      sEntry.config = cloneFilmHalationConfig(bucket.config);
      sEntry.updatedAt = bucket.updatedAt;
      scopes.push(
        sEntry as { scopeKey: string; config: FilmHalationWeaveConfig; updatedAt: string },
      );
    }
  }

  const envelope = Object.create(null) as Record<string, unknown>;
  envelope.version = FILM_HALATION_STORAGE_VERSION;
  envelope.scopes = scopes;
  envelope.quarantined = quarantined;
  return JSON.stringify(envelope);
}

/**
 * Read-only hydration from `localStorage`. ZERO `setItem` / `removeItem` calls.
 */
export function hydrateFromStorage(): void {
  if (hydrated) return;
  const storage = resolveStorage();
  if (!storage) return;

  const read = readRawFromStorage(storage);
  if (!read.ok) return;

  hydrated = true;
  buckets = new Map();
  snapshotCache = new Map();
  storageCorrupted = false;
  corruptedRawCache = null;
  lastError = null;

  if (read.raw === null) return;

  const scanned = scanStrictJson(read.raw, {
    maxBytes: FILM_MAX_STORAGE_BYTES,
    maxNodes: FILM_MAX_STORAGE_NODES,
    maxDepth: FILM_MAX_STORAGE_DEPTH,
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
    env.version !== FILM_HALATION_STORAGE_VERSION ||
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
    if (
      !Object.hasOwn(entry, "scopeKey") ||
      !Object.hasOwn(entry, "config") ||
      !Object.hasOwn(entry, "updatedAt")
    ) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      lastError = "保存領域の必須スコープキーが欠落しているため保護ロック中です。";
      return;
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
    seenKeys.add(scopeKey);

    const validated = validateFilmHalationConfig(entry.config);
    if (!validated.ok) {
      nextBuckets.set(scopeKey, {
        config: createDefaultFilmHalationConfig(),
        updatedAt,
        undoStack: [],
        redoStack: [],
        quarantined: { raw: entry.config, reason: validated.error },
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
    if (
      !Object.hasOwn(qEntry, "scopeKey") ||
      !Object.hasOwn(qEntry, "raw") ||
      !Object.hasOwn(qEntry, "reason")
    ) {
      storageCorrupted = true;
      corruptedRawCache = read.raw;
      lastError = "保存領域の必須隔離キーが欠落しているため保護ロック中です。";
      return;
    }
    const scopeKey = qEntry.scopeKey;
    const reason = qEntry.reason;
    if (
      typeof scopeKey !== "string" ||
      scopeKey.length === 0 ||
      scopeKey.length > 256 ||
      typeof reason !== "string" ||
      reason.length === 0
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
      config: createDefaultFilmHalationConfig(),
      updatedAt: DEFAULT_UPDATED_AT,
      undoStack: [],
      redoStack: [],
      quarantined: { raw: qEntry.raw, reason },
    });
  }

  buckets = nextBuckets;
}

function persistWithThreePointRollback(
  nextBuckets: Map<string, ScopeBucket>,
  prevBuckets: Map<string, ScopeBucket>,
  prevCorrupted: boolean,
  prevCorruptedRaw: string | null,
  prevLastError: string | null,
  isClearCorruption = false,
): FilmHalationActionResult {
  const rollback = (error: string): FilmHalationActionResult => {
    buckets = prevBuckets;
    storageCorrupted = prevCorrupted;
    corruptedRawCache = prevCorruptedRaw;
    lastError = prevLastError;
    emit();
    return { ok: false, error };
  };

  if (!hydrated) {
    return rollback("保存領域が未初期化のため変更を拒否しました。");
  }

  const storage = resolveStorage();
  if (!storage) {
    return rollback("保存領域が利用できないため変更を巻き戻しました。");
  }

  const prevRead = readRawFromStorage(storage);
  if (!prevRead.ok) {
    return rollback("保存領域の事前読込に失敗したため変更を巻き戻しました。");
  }

  let serialized: string;
  try {
    serialized = serializeBuckets(nextBuckets);
  } catch {
    return rollback("保存データの直列化に失敗したため変更を巻き戻しました。");
  }

  if (utf8ByteLength(serialized) > FILM_MAX_STORAGE_BYTES) {
    return rollback("保存データ合計サイズが上限（4 MiB）を超えるため変更を巻き戻しました。");
  }

  const preScan = scanStrictJson(serialized, {
    maxBytes: FILM_MAX_STORAGE_BYTES,
    maxNodes: FILM_MAX_STORAGE_NODES,
    maxDepth: FILM_MAX_STORAGE_DEPTH,
  });
  if (!preScan.ok) {
    return rollback(`保存前検証に失敗したため変更を巻き戻しました（${preScan.error}）。`);
  }

  const restorePreviousStorage = (): boolean => {
    try {
      const targetRaw = prevRead.raw !== null ? prevRead.raw : prevCorruptedRaw;
      if (targetRaw !== null) {
        storage.setItem(FILM_HALATION_STORAGE_KEY, targetRaw);
      } else if (typeof storage.removeItem === "function") {
        storage.removeItem(FILM_HALATION_STORAGE_KEY);
      }
      const verify = readRawFromStorage(storage);
      return verify.ok && verify.raw === targetRaw;
    } catch {
      return false;
    }
  };

  try {
    if (isClearCorruption && nextBuckets.size === 0 && typeof storage.removeItem === "function") {
      storage.removeItem(FILM_HALATION_STORAGE_KEY);
      const readBackRemove = readRawFromStorage(storage);
      if (!readBackRemove.ok || readBackRemove.raw !== null) {
        const restored = restorePreviousStorage();
        return rollback(
          restored
            ? "破損解除後の読み戻し検証に失敗したため、破損状態・履歴・保存領域を巻き戻しました。"
            : "破損解除と元データの復元に失敗しました。破損保護状態を維持しています。",
        );
      }
    } else {
      storage.setItem(FILM_HALATION_STORAGE_KEY, serialized);
      const readBack = readRawFromStorage(storage);
      if (!readBack.ok || readBack.raw !== serialized) {
        const restored = restorePreviousStorage();
        return rollback(
          restored
            ? "保存後の読み戻し検証に失敗したため、メモリ・履歴・保存領域の 3 点を巻き戻しました。"
            : "読み戻し検証と元データの復元に失敗しました。",
        );
      }
    }
  } catch {
    const restored = restorePreviousStorage();
    return rollback(
      restored
        ? "保存に失敗したため、メモリ・履歴・保存領域を直前状態へ巻き戻しました。"
        : "保存および元データの復元に失敗しました。",
    );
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

function extractProjectIdFromNormalizedKey(scopeKey: string): string {
  const m = /(?:^|\|)p=([^|]+)/.exec(scopeKey);
  if (!m) return "__default__";
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return "__default__";
  }
}

export function getFilmHalationSnapshot(
  rawScope?: string | FilmHalationScopeParts | null,
): FilmHalationStoreSnapshot {
  hydrateFromStorage();
  const scopeKey = normalizeFilmHalationScopeKey(rawScope);
  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;

  const bucket = buckets.get(scopeKey) ?? createEmptyBucket();
  const snap: FilmHalationStoreSnapshot = {
    scopeKey,
    projectId: extractProjectIdFromNormalizedKey(scopeKey),
    config: cloneFilmHalationConfig(bucket.config),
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

export function useFilmHalationWeave(
  rawScope?: string | FilmHalationScopeParts | null,
): FilmHalationStoreSnapshot {
  const scopeKey = normalizeFilmHalationScopeKey(rawScope);
  return useSyncExternalStore(
    subscribe,
    () => getFilmHalationSnapshot(scopeKey),
    () => getFilmHalationSnapshot(scopeKey),
  );
}

function commitConfig(
  rawScope: string | FilmHalationScopeParts | null | undefined,
  candidate: FilmHalationWeaveConfig,
  recordUndo = true,
): FilmHalationActionResult {
  hydrateFromStorage();
  if (!hydrated) {
    return { ok: false, error: "保存領域が利用できないため変更を保存できません。" };
  }
  const scopeKey = normalizeFilmHalationScopeKey(rawScope);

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

  const validated = validateFilmHalationConfig(candidate);
  if (!validated.ok) return validated;

  const currentCfg = existing?.config ?? createDefaultFilmHalationConfig();
  if (areFilmHalationConfigsEqual(currentCfg, validated.value)) {
    return { ok: true };
  }

  const prevBuckets = cloneBucketsMap(buckets);
  const nextBuckets = cloneBucketsMap(buckets);
  const bucket = getOrCreateBucket(nextBuckets, scopeKey);

  if (recordUndo) {
    bucket.undoStack = [
      ...bucket.undoStack.slice(-(FILM_HALATION_MAX_HISTORY - 1)),
      cloneFilmHalationConfig(bucket.config),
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

export const filmHalationWeaveActions = {
  hydrateFromStorage,
  commitConfig,

  applyPreset(
    rawScope: string | FilmHalationScopeParts | null | undefined,
    presetId: FilmHalationPresetId,
  ): FilmHalationActionResult {
    const preset = FILM_HALATION_PRESETS.find((p) => p.id === presetId);
    if (!preset) return { ok: false, error: "指定された演出見本が見つかりません。" };
    return commitConfig(rawScope, cloneFilmHalationConfig(preset.config), true);
  },

  undo(rawScope: string | FilmHalationScopeParts | null | undefined): FilmHalationActionResult {
    hydrateFromStorage();
    if (!hydrated) return { ok: false, error: "保存領域が利用できないため操作できません。" };
    const scopeKey = normalizeFilmHalationScopeKey(rawScope);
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
      ...bucket.redoStack.slice(-(FILM_HALATION_MAX_HISTORY - 1)),
      cloneFilmHalationConfig(bucket.config),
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

  redo(rawScope: string | FilmHalationScopeParts | null | undefined): FilmHalationActionResult {
    hydrateFromStorage();
    if (!hydrated) return { ok: false, error: "保存領域が利用できないため操作できません。" };
    const scopeKey = normalizeFilmHalationScopeKey(rawScope);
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
      ...bucket.undoStack.slice(-(FILM_HALATION_MAX_HISTORY - 1)),
      cloneFilmHalationConfig(bucket.config),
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

  resetScope(
    rawScope: string | FilmHalationScopeParts | null | undefined,
  ): FilmHalationActionResult {
    return commitConfig(rawScope, createDefaultFilmHalationConfig(), true);
  },

  importPackJson(
    rawScope: string | FilmHalationScopeParts | null | undefined,
    rawJson: string,
  ): FilmHalationActionResult {
    const parsed = importFilmHalationPackJson(rawJson);
    if (!parsed.ok) return parsed;
    return commitConfig(rawScope, parsed.value, true);
  },

  clearScopeQuarantine(
    rawScope: string | FilmHalationScopeParts | null | undefined,
  ): FilmHalationActionResult {
    hydrateFromStorage();
    if (!hydrated) return { ok: false, error: "保存領域が利用できないため操作できません。" };
    const scopeKey = normalizeFilmHalationScopeKey(rawScope);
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
    bucket.config = createDefaultFilmHalationConfig();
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

  clearTopLevelCorruption(): FilmHalationActionResult {
    hydrateFromStorage();
    if (!hydrated) return { ok: false, error: "保存領域が利用できないため操作できません。" };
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
          storage.removeItem(FILM_HALATION_STORAGE_KEY);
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
