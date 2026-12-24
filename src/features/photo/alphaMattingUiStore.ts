import { useSyncExternalStore } from "react";
import {
  ALPHA_MATTING_MAX_DEPTH,
  ALPHA_MATTING_MAX_STORAGE_BYTES,
  ALPHA_MATTING_MAX_STORAGE_NODES,
  ALPHA_MATTING_STORAGE_SCHEMA,
  ALPHA_MATTING_UNDO_LIMIT,
  type AlphaMattingConfig,
  type AlphaMattingSampleId,
  applyAlphaMattingSamplePreset,
  areAlphaMattingConfigsEqual,
  cloneAlphaMattingConfig,
  createDefaultAlphaMattingConfig,
  importAlphaMattingJson,
  measureUtf8Bytes,
  normalizeAmScopeParts,
  scanStrictAmJson,
  type ValidationResult,
  validateAlphaMattingConfig,
} from "./alphaMattingUiEngine";

export const ALPHA_MATTING_STORAGE_KEY = "shitateya.alphaMattingStudio.v1";

interface QuarantinedScopeRecord {
  readonly __quarantined: true;
  readonly raw: unknown;
  readonly reason: string;
}

interface AmHistoryEntry {
  readonly config: AlphaMattingConfig;
  readonly updatedAt: string;
}

interface ScopeBucket {
  config: AlphaMattingConfig;
  updatedAt: string;
  undoStack: AmHistoryEntry[];
  redoStack: AmHistoryEntry[];
  quarantined: QuarantinedScopeRecord | null;
}

export interface AlphaMattingScopeSnapshot {
  readonly projectId: string;
  readonly layerName: string;
  readonly scopeKey: string;
  readonly config: AlphaMattingConfig;
  readonly updatedAt: string;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly quarantineReason: string | null;
  readonly storageCorrupted: boolean;
  readonly lastError: string | null;
}

type PersistedEntryTuple = readonly [string, Record<string, unknown>];

const DEFAULT_UPDATED_AT = "2026-12-24T00:00:00.000Z";
const FALLBACK_SCOPE_KEY = JSON.stringify(["default-project", "active-layer"]);

let hydrated = false;
let storageCorrupted = false;
let corruptedRawCache: string | null = null;
let lastError: string | null = null;
let buckets = new Map<string, ScopeBucket>();
let snapshotCache = new Map<string, AlphaMattingScopeSnapshot>();
const listeners = new Set<() => void>();

function resolveStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
      return null;
    }
    const s = globalThis.localStorage;
    if (!s || typeof s.getItem !== "function" || typeof s.setItem !== "function") {
      return null;
    }
    return s;
  } catch {
    return null;
  }
}

function createEmptyBucket(): ScopeBucket {
  return {
    config: createDefaultAlphaMattingConfig(),
    updatedAt: DEFAULT_UPDATED_AT,
    undoStack: [],
    redoStack: [],
    quarantined: null,
  };
}

function cloneBucket(b: ScopeBucket): ScopeBucket {
  return {
    config: cloneAlphaMattingConfig(b.config),
    updatedAt: b.updatedAt,
    undoStack: b.undoStack.map((e) => ({
      config: cloneAlphaMattingConfig(e.config),
      updatedAt: e.updatedAt,
    })),
    redoStack: b.redoStack.map((e) => ({
      config: cloneAlphaMattingConfig(e.config),
      updatedAt: e.updatedAt,
    })),
    quarantined: b.quarantined ? { ...b.quarantined } : null,
  };
}

function cloneBucketsMap(src: Map<string, ScopeBucket>): Map<string, ScopeBucket> {
  const out = new Map<string, ScopeBucket>();
  for (const [k, v] of src.entries()) {
    out.set(k, cloneBucket(v));
  }
  return out;
}

function clearCaches(): void {
  snapshotCache = new Map();
}

function emit(): void {
  clearCaches();
  for (const listener of listeners) {
    listener();
  }
}

function readRawSafely(storage: Storage): { ok: true; raw: string | null } | { ok: false } {
  try {
    return { ok: true, raw: storage.getItem(ALPHA_MATTING_STORAGE_KEY) };
  } catch {
    return { ok: false };
  }
}

/**
 * Serializes scopes as an entry array ([scopeKey, record][]) so ALL 6 polluted
 * prototype keys survive JSON round-trip without collision or loss.
 */
function serializePayload(map: Map<string, ScopeBucket>): string {
  const entries: PersistedEntryTuple[] = [];
  for (const [scopeKey, bucket] of map.entries()) {
    const record: Record<string, unknown> = bucket.quarantined
      ? {
          __quarantined: true,
          raw: bucket.quarantined.raw,
          reason: bucket.quarantined.reason,
        }
      : {
          config: cloneAlphaMattingConfig(bucket.config),
          updatedAt: bucket.updatedAt,
        };
    entries.push([scopeKey, record]);
  }
  return JSON.stringify({
    schema: ALPHA_MATTING_STORAGE_SCHEMA,
    entries,
  });
}

function isQuarantinedRecord(v: unknown): v is QuarantinedScopeRecord {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return Object.hasOwn(o, "__quarantined") && o.__quarantined === true && Object.hasOwn(o, "raw");
}

const ALLOWED_ROOT_KEYS = new Set<string>(["schema", "entries"]);
const ALLOWED_ENTRY_KEYS = new Set<string>(["config", "updatedAt"]);
const ALLOWED_QUARANTINE_KEYS = new Set<string>(["__quarantined", "raw", "reason"]);

function parseScopeKeyDisplay(scopeKey: string): { projectId: string; layerName: string } {
  try {
    const parsed = JSON.parse(scopeKey) as unknown;
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string"
    ) {
      return { projectId: parsed[0], layerName: parsed[1] };
    }
  } catch {
    // Fallback for malformed keys
  }
  return { projectId: "default-project", layerName: "active-layer" };
}

export function hydrateAlphaMattingFromStorage(): void {
  const storage = resolveStorage();
  if (!storage) return;
  hydrated = true;

  const readRes = readRawSafely(storage);
  if (!readRes.ok) {
    storageCorrupted = true;
    corruptedRawCache = null;
    lastError = "保存領域の読み取りに失敗しました。既存データを保護して初期表示で続行します。";
    clearCaches();
    return;
  }
  if (readRes.raw === null || readRes.raw.trim() === "") {
    storageCorrupted = false;
    corruptedRawCache = null;
    lastError = null;
    clearCaches();
    return;
  }

  const scanRes = scanStrictAmJson(readRes.raw, {
    maxBytes: ALPHA_MATTING_MAX_STORAGE_BYTES,
    maxNodes: ALPHA_MATTING_MAX_STORAGE_NODES,
    maxDepth: ALPHA_MATTING_MAX_DEPTH,
    rejectQuarantined: false,
  });
  if (!scanRes.ok) {
    storageCorrupted = true;
    corruptedRawCache = readRes.raw;
    buckets = new Map();
    lastError = `保存データが破損しているため保護モードで起動しました（${scanRes.error}）。`;
    clearCaches();
    return;
  }

  const root = scanRes.value;
  for (const k of Object.keys(root)) {
    if (!ALLOWED_ROOT_KEYS.has(k)) {
      storageCorrupted = true;
      corruptedRawCache = readRes.raw;
      buckets = new Map();
      lastError =
        "保存データのトップレベルに未知のキーが含まれているため保護モードで起動しました。";
      clearCaches();
      return;
    }
  }
  if (root.schema !== ALPHA_MATTING_STORAGE_SCHEMA || !Array.isArray(root.entries)) {
    storageCorrupted = true;
    corruptedRawCache = readRes.raw;
    buckets = new Map();
    lastError = "保存データのトップレベル形式が不正なため保護モードで起動しました。";
    clearCaches();
    return;
  }

  const nextBuckets = new Map<string, ScopeBucket>();
  const seenKeys = new Set<string>();
  const duplicateKeys = new Set<string>();

  for (const row of root.entries) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== "string") {
      storageCorrupted = true;
      corruptedRawCache = readRes.raw;
      buckets = new Map();
      lastError = "保存エントリ配列の形式が不正なため保護モードで起動しました。";
      clearCaches();
      return;
    }
    const [scopeKey, rawEntry] = row;
    if (seenKeys.has(scopeKey)) {
      duplicateKeys.add(scopeKey);
      const qBucket = createEmptyBucket();
      qBucket.quarantined = {
        __quarantined: true,
        raw: rawEntry,
        reason: "同一スコープの重複エントリを検出したため隔離しました。",
      };
      nextBuckets.set(scopeKey, qBucket);
      continue;
    }
    seenKeys.add(scopeKey);

    if (isQuarantinedRecord(rawEntry)) {
      const qKeysValid = Object.keys(rawEntry).every((k) => ALLOWED_QUARANTINE_KEYS.has(k));
      const b = createEmptyBucket();
      b.quarantined = {
        __quarantined: true,
        raw: rawEntry.raw,
        reason:
          qKeysValid && typeof rawEntry.reason === "string"
            ? rawEntry.reason
            : "保存データが破損しているため隔離しました。",
      };
      nextBuckets.set(scopeKey, b);
      continue;
    }

    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      const b = createEmptyBucket();
      b.quarantined = {
        __quarantined: true,
        raw: rawEntry,
        reason: "スコープデータの構造が不正なため隔離しました。",
      };
      nextBuckets.set(scopeKey, b);
      continue;
    }

    const entryObj = rawEntry as Record<string, unknown>;
    const hasUnknownEntryKey = Object.keys(entryObj).some((k) => !ALLOWED_ENTRY_KEYS.has(k));
    if (hasUnknownEntryKey) {
      const b = createEmptyBucket();
      b.quarantined = {
        __quarantined: true,
        raw: rawEntry,
        reason: "スコープデータに未知のキーが含まれているため隔離しました。",
      };
      nextBuckets.set(scopeKey, b);
      continue;
    }

    const cfgRes = validateAlphaMattingConfig(entryObj.config);
    if (!cfgRes.ok) {
      const b = createEmptyBucket();
      b.quarantined = {
        __quarantined: true,
        raw: rawEntry,
        reason: `スコープデータが不正なため隔離しました（${cfgRes.error}）。`,
      };
      nextBuckets.set(scopeKey, b);
      continue;
    }

    const updatedAt =
      typeof entryObj.updatedAt === "string" && entryObj.updatedAt.trim().length > 0
        ? entryObj.updatedAt
        : DEFAULT_UPDATED_AT;
    nextBuckets.set(scopeKey, {
      config: cfgRes.value,
      updatedAt,
      undoStack: [],
      redoStack: [],
      quarantined: null,
    });
  }

  for (const dup of duplicateKeys) {
    const existing = nextBuckets.get(dup);
    if (existing && !existing.quarantined) {
      existing.quarantined = {
        __quarantined: true,
        raw: existing.config,
        reason: "同一スコープの重複エントリを検出したため隔離しました。",
      };
    }
  }

  buckets = nextBuckets;
  storageCorrupted = false;
  corruptedRawCache = null;
  lastError = null;
  clearCaches();
}

export function resetAlphaMattingStoreForTest(): void {
  hydrated = false;
  storageCorrupted = false;
  corruptedRawCache = null;
  lastError = null;
  buckets = new Map();
  clearCaches();
  listeners.clear();
}

function ensureHydrated(): void {
  if (!hydrated) {
    hydrateAlphaMattingFromStorage();
  }
}

function resolveScopeOrFallback(
  rawProjectId?: string | null,
  rawLayerName?: string | null,
): ValidationResult<{ projectId: string; layerName: string; scopeKey: string }> {
  return normalizeAmScopeParts(rawProjectId, rawLayerName);
}

function persistWithThreePointRollback(
  prevBuckets: Map<string, ScopeBucket>,
  nextBuckets: Map<string, ScopeBucket>,
  prevError: string | null,
): ValidationResult<true> {
  const storage = resolveStorage();
  if (!storage) {
    buckets = nextBuckets;
    lastError = null;
    emit();
    return { ok: true, value: true };
  }
  if (storageCorrupted) {
    const msg = "保存領域が保護モード（破損検知）のため書き込みを停止しています。";
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }

  const readBefore = readRawSafely(storage);
  if (!readBefore.ok) {
    const msg = "保存領域の状態確認に失敗したため、既存データを保護して書き込みを中止しました。";
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }
  const prevRaw = readBefore.raw;

  const serialized = serializePayload(nextBuckets);
  if (measureUtf8Bytes(serialized) > ALPHA_MATTING_MAX_STORAGE_BYTES) {
    const msg = "合算保存サイズ上限（4 MiB）を超えたため保存を中止しました。";
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }
  const sizeCheck = scanStrictAmJson(serialized, {
    maxBytes: ALPHA_MATTING_MAX_STORAGE_BYTES,
    maxNodes: ALPHA_MATTING_MAX_STORAGE_NODES,
    maxDepth: ALPHA_MATTING_MAX_DEPTH,
    rejectQuarantined: false,
  });
  if (!sizeCheck.ok) {
    const msg = `保存上限を超えたため保存を中止しました（${sizeCheck.error}）。`;
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }

  try {
    storage.setItem(ALPHA_MATTING_STORAGE_KEY, serialized);
    const readback = storage.getItem(ALPHA_MATTING_STORAGE_KEY);
    if (readback !== serialized) {
      throw new Error("readback_mismatch");
    }
  } catch {
    // 3-point rollback: memory + storage + error state
    buckets = prevBuckets;
    try {
      if (prevRaw === null) {
        if (typeof storage.removeItem === "function") {
          storage.removeItem(ALPHA_MATTING_STORAGE_KEY);
        }
      } else {
        storage.setItem(ALPHA_MATTING_STORAGE_KEY, prevRaw);
      }
    } catch {
      // Preserve rollback error alert
    }
    const msg = "保存領域への書き込みまたは検証に失敗したため、変更前の状態へ巻き戻しました。";
    lastError = prevError ? `${msg}` : msg;
    emit();
    return { ok: false, error: msg };
  }

  buckets = nextBuckets;
  lastError = null;
  emit();
  return { ok: true, value: true };
}

export function getAlphaMattingScopeSnapshot(
  rawProjectId?: string | null,
  rawLayerName?: string | null,
): AlphaMattingScopeSnapshot {
  ensureHydrated();
  const scopeRes = resolveScopeOrFallback(rawProjectId, rawLayerName);
  const scopeKey = scopeRes.ok ? scopeRes.value.scopeKey : FALLBACK_SCOPE_KEY;
  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;

  const { projectId, layerName } = scopeRes.ok
    ? scopeRes.value
    : parseScopeKeyDisplay(FALLBACK_SCOPE_KEY);
  const bucket = buckets.get(scopeKey);
  const snap: AlphaMattingScopeSnapshot = {
    projectId,
    layerName,
    scopeKey,
    config: bucket ? cloneAlphaMattingConfig(bucket.config) : createDefaultAlphaMattingConfig(),
    updatedAt: bucket ? bucket.updatedAt : DEFAULT_UPDATED_AT,
    undoCount: bucket ? bucket.undoStack.length : 0,
    redoCount: bucket ? bucket.redoStack.length : 0,
    quarantined: Boolean(bucket?.quarantined),
    quarantineReason: bucket?.quarantined?.reason ?? null,
    storageCorrupted,
    lastError: scopeRes.ok ? lastError : scopeRes.error,
  };
  snapshotCache.set(scopeKey, snap);
  return snap;
}

export function subscribeAlphaMattingStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAlphaMattingScope(
  projectId?: string | null,
  layerName?: string | null,
): AlphaMattingScopeSnapshot {
  return useSyncExternalStore(
    subscribeAlphaMattingStore,
    () => getAlphaMattingScopeSnapshot(projectId, layerName),
    () => getAlphaMattingScopeSnapshot(projectId, layerName),
  );
}

function commitMutation(
  rawProjectId: string | null | undefined,
  rawLayerName: string | null | undefined,
  nextConfig: AlphaMattingConfig,
  options?: { readonly pushUndo?: boolean; readonly allowClearQuarantine?: boolean },
): ValidationResult<true> {
  ensureHydrated();
  const scopeRes = resolveScopeOrFallback(rawProjectId, rawLayerName);
  if (!scopeRes.ok) {
    lastError = scopeRes.error;
    emit();
    return scopeRes;
  }
  const { scopeKey } = scopeRes.value;

  if (storageCorrupted) {
    const msg =
      corruptedRawCache !== null
        ? "保存データが破損しているため保護モード中です。元データを保護し書き込みを停止しています。"
        : "保存領域が読み取れないため書き込みを停止しています。";
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }

  const validRes = validateAlphaMattingConfig(nextConfig);
  if (!validRes.ok) {
    lastError = validRes.error;
    emit();
    return validRes;
  }

  const prevBuckets = cloneBucketsMap(buckets);
  const prevError = lastError;
  const existing = prevBuckets.get(scopeKey) ?? createEmptyBucket();

  if (existing.quarantined && !options?.allowClearQuarantine) {
    const msg =
      "このスコープの保存データは破損により隔離中です。明示的な「隔離を解除」を実行してください。";
    lastError = msg;
    emit();
    return { ok: false, error: msg };
  }

  if (!existing.quarantined && areAlphaMattingConfigsEqual(existing.config, validRes.value)) {
    lastError = null;
    emit();
    return { ok: true, value: true };
  }

  const nextBuckets = cloneBucketsMap(prevBuckets);
  const nextBucket = cloneBucket(existing);
  const nowIso = new Date().toISOString();

  if (options?.pushUndo !== false && !existing.quarantined) {
    nextBucket.undoStack.push({
      config: cloneAlphaMattingConfig(existing.config),
      updatedAt: existing.updatedAt,
    });
    if (nextBucket.undoStack.length > ALPHA_MATTING_UNDO_LIMIT) {
      nextBucket.undoStack.splice(0, nextBucket.undoStack.length - ALPHA_MATTING_UNDO_LIMIT);
    }
    nextBucket.redoStack = [];
  }
  if (options?.allowClearQuarantine) {
    nextBucket.quarantined = null;
    nextBucket.undoStack = [];
    nextBucket.redoStack = [];
  }
  nextBucket.config = validRes.value;
  nextBucket.updatedAt = nowIso;
  nextBuckets.set(scopeKey, nextBucket);

  return persistWithThreePointRollback(prevBuckets, nextBuckets, prevError);
}

export const alphaMattingActions = {
  updateConfig(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
    nextConfig: AlphaMattingConfig,
  ): ValidationResult<true> {
    return commitMutation(projectId, layerName, nextConfig, { pushUndo: true });
  },

  applySamplePreset(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
    sampleId: AlphaMattingSampleId,
  ): ValidationResult<true> {
    ensureHydrated();
    const snap = getAlphaMattingScopeSnapshot(projectId, layerName);
    return commitMutation(
      projectId,
      layerName,
      applyAlphaMattingSamplePreset(snap.config, sampleId),
      { pushUndo: true },
    );
  },

  resetScope(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
  ): ValidationResult<true> {
    return commitMutation(projectId, layerName, createDefaultAlphaMattingConfig(), {
      pushUndo: true,
    });
  },

  importPackJson(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
    rawJson: string,
  ): ValidationResult<true> {
    ensureHydrated();
    const scopeRes = resolveScopeOrFallback(projectId, layerName);
    if (!scopeRes.ok) {
      lastError = scopeRes.error;
      emit();
      return scopeRes;
    }
    if (storageCorrupted) {
      const msg = "保存データが破損しているため保護モード中です。取り込みを停止しています。";
      lastError = msg;
      emit();
      return { ok: false, error: msg };
    }
    if (buckets.get(scopeRes.value.scopeKey)?.quarantined) {
      const msg =
        "このスコープは隔離中のため取り込みできません。明示的な「隔離を解除」を実行してください。";
      lastError = msg;
      emit();
      return { ok: false, error: msg };
    }
    const parsed = importAlphaMattingJson(rawJson);
    if (!parsed.ok) {
      lastError = parsed.error;
      emit();
      return parsed;
    }
    return commitMutation(projectId, layerName, parsed.value, { pushUndo: true });
  },

  undo(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
  ): ValidationResult<true> {
    ensureHydrated();
    if (storageCorrupted) {
      const msg = "保存データが破損しているため保護モード中です。元に戻す操作を停止しています。";
      lastError = msg;
      emit();
      return { ok: false, error: msg };
    }
    const scopeRes = resolveScopeOrFallback(projectId, layerName);
    if (!scopeRes.ok) {
      lastError = scopeRes.error;
      emit();
      return scopeRes;
    }
    const { scopeKey } = scopeRes.value;
    const prevBuckets = cloneBucketsMap(buckets);
    const prevError = lastError;
    const existing = prevBuckets.get(scopeKey);
    if (!existing) return { ok: true, value: true };
    if (existing.quarantined) {
      const msg =
        "このスコープは隔離中のため元に戻せません。明示的な「隔離を解除」を実行してください。";
      lastError = msg;
      emit();
      return { ok: false, error: msg };
    }
    if (existing.undoStack.length === 0) {
      return { ok: true, value: true };
    }
    const nextBuckets = cloneBucketsMap(prevBuckets);
    const nextBucket = cloneBucket(existing);
    const popped = nextBucket.undoStack.pop() as AmHistoryEntry;
    nextBucket.redoStack.push({
      config: cloneAlphaMattingConfig(nextBucket.config),
      updatedAt: nextBucket.updatedAt,
    });
    if (nextBucket.redoStack.length > ALPHA_MATTING_UNDO_LIMIT) {
      nextBucket.redoStack.splice(0, nextBucket.redoStack.length - ALPHA_MATTING_UNDO_LIMIT);
    }
    nextBucket.config = popped.config;
    nextBucket.updatedAt = popped.updatedAt;
    nextBuckets.set(scopeKey, nextBucket);
    return persistWithThreePointRollback(prevBuckets, nextBuckets, prevError);
  },

  redo(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
  ): ValidationResult<true> {
    ensureHydrated();
    if (storageCorrupted) {
      const msg = "保存データが破損しているため保護モード中です。やり直し操作を停止しています。";
      lastError = msg;
      emit();
      return { ok: false, error: msg };
    }
    const scopeRes = resolveScopeOrFallback(projectId, layerName);
    if (!scopeRes.ok) {
      lastError = scopeRes.error;
      emit();
      return scopeRes;
    }
    const { scopeKey } = scopeRes.value;
    const prevBuckets = cloneBucketsMap(buckets);
    const prevError = lastError;
    const existing = prevBuckets.get(scopeKey);
    if (!existing) return { ok: true, value: true };
    if (existing.quarantined) {
      const msg =
        "このスコープは隔離中のためやり直せません。明示的な「隔離を解除」を実行してください。";
      lastError = msg;
      emit();
      return { ok: false, error: msg };
    }
    if (existing.redoStack.length === 0) {
      return { ok: true, value: true };
    }
    const nextBuckets = cloneBucketsMap(prevBuckets);
    const nextBucket = cloneBucket(existing);
    const popped = nextBucket.redoStack.pop() as AmHistoryEntry;
    nextBucket.undoStack.push({
      config: cloneAlphaMattingConfig(nextBucket.config),
      updatedAt: nextBucket.updatedAt,
    });
    if (nextBucket.undoStack.length > ALPHA_MATTING_UNDO_LIMIT) {
      nextBucket.undoStack.splice(0, nextBucket.undoStack.length - ALPHA_MATTING_UNDO_LIMIT);
    }
    nextBucket.config = popped.config;
    nextBucket.updatedAt = popped.updatedAt;
    nextBuckets.set(scopeKey, nextBucket);
    return persistWithThreePointRollback(prevBuckets, nextBuckets, prevError);
  },

  clearScopeQuarantine(
    projectId: string | null | undefined,
    layerName: string | null | undefined,
  ): ValidationResult<true> {
    return commitMutation(projectId, layerName, createDefaultAlphaMattingConfig(), {
      pushUndo: false,
      allowClearQuarantine: true,
    });
  },

  /** Explicitly resets corrupted top-level storage with full 3-point rollback on failure. */
  clearTopLevelCorruption(): ValidationResult<true> {
    ensureHydrated();
    const prevBuckets = cloneBucketsMap(buckets);
    const prevCorrupted = storageCorrupted;
    const prevRawCache = corruptedRawCache;
    const prevError = lastError;

    const storage = resolveStorage();
    const nextBuckets = new Map<string, ScopeBucket>();
    const serialized = serializePayload(nextBuckets);

    if (storage) {
      try {
        storage.setItem(ALPHA_MATTING_STORAGE_KEY, serialized);
        const readback = storage.getItem(ALPHA_MATTING_STORAGE_KEY);
        if (readback !== serialized) {
          throw new Error("readback_mismatch");
        }
      } catch {
        // Full 3-point rollback: memory + storage raw + corruption/raw flags + error message
        buckets = prevBuckets;
        storageCorrupted = prevCorrupted;
        corruptedRawCache = prevRawCache;
        if (prevRawCache !== null) {
          try {
            storage.setItem(ALPHA_MATTING_STORAGE_KEY, prevRawCache);
          } catch {
            // Keep rollback error surfaced even if storage write throws again
          }
        }
        lastError =
          prevError ?? "破損データの初期化に失敗したため、保護モードのままロールバックしました。";
        emit();
        return {
          ok: false,
          error: "破損データの初期化に失敗したため、保護モードのままロールバックしました。",
        };
      }
    }

    buckets = nextBuckets;
    storageCorrupted = false;
    corruptedRawCache = null;
    lastError = null;
    emit();
    return { ok: true, value: true };
  },

  clearError(): void {
    if (!storageCorrupted && lastError !== null) {
      lastError = null;
      emit();
    }
  },
};
