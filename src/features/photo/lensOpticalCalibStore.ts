import { useSyncExternalStore } from "react";
import {
  applyLensOpticalPreset,
  areLensOpticalConfigsEqual,
  buildOpticalScopeKey,
  cloneLensOpticalConfig,
  createDefaultLensOpticalConfig,
  LENS_OPTICAL_CALIB_STORAGE_SCHEMA,
  LENS_OPTICAL_MAX_STORAGE_BYTES,
  LENS_OPTICAL_MAX_STORAGE_DEPTH,
  LENS_OPTICAL_MAX_STORAGE_NODES,
  LENS_OPTICAL_UNDO_LIMIT,
  type LensOpticalCalibConfig,
  type LensOpticalNumericKey,
  type LensOpticalPresetId,
  scanStrictLensCalibJson,
  utf8ByteLength,
  type ValidationResult,
  validateLensOpticalConfig,
  validateOpticalLabel,
  validateOpticalNumericParam,
} from "./lensOpticalCalibEngine";

export const LENS_OPTICAL_CALIB_STORAGE_KEY = "shitateya.lensOpticalCalib.v1";

interface QuarantinedScopeEntry {
  readonly __quarantined: true;
  readonly raw: unknown;
  readonly reason: string;
}

interface OpticalHistoryEntry {
  readonly config: LensOpticalCalibConfig;
  readonly updatedAt: string;
}

interface ScopeBucket {
  config: LensOpticalCalibConfig;
  updatedAt: string;
  undoStack: OpticalHistoryEntry[];
  redoStack: OpticalHistoryEntry[];
  quarantined: QuarantinedScopeEntry | null;
}

export interface LensOpticalScopeSnapshot {
  readonly scopeKey: string;
  readonly config: LensOpticalCalibConfig;
  readonly updatedAt: string;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly quarantined: boolean;
  readonly quarantineReason: string | null;
  readonly storageCorrupted: boolean;
  readonly lastError: string | null;
}

export interface LensOpticalStoreMeta {
  readonly hydrated: boolean;
  readonly storageCorrupted: boolean;
  readonly lastError: string | null;
}

const DEFAULT_UPDATED_AT = "2026-12-24T00:00:00.000Z";
const ALLOWED_STORAGE_ENVELOPE_KEYS: ReadonlySet<string> = new Set(["schema", "entries"]);
const ALLOWED_NORMAL_ENTRY_KEYS: ReadonlySet<string> = new Set(["scopeKey", "config", "updatedAt"]);
const ALLOWED_QUARANTINE_ENTRY_KEYS: ReadonlySet<string> = new Set([
  "scopeKey",
  "__quarantined",
  "raw",
  "reason",
]);

let hydrated = false;
let storageCorrupted = false;
let corruptedRawCache: string | null = null;
let lastError: string | null = null;
let buckets = new Map<string, ScopeBucket>();
let snapshotCache = new Map<string, LensOpticalScopeSnapshot>();
let metaCache: LensOpticalStoreMeta | null = null;
const listeners = new Set<() => void>();

/**
 * Supports prototype-inherited `localStorage` (`!("localStorage" in globalThis)`).
 */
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

function createEmptyBucket(): ScopeBucket {
  return {
    config: createDefaultLensOpticalConfig(),
    updatedAt: DEFAULT_UPDATED_AT,
    undoStack: [],
    redoStack: [],
    quarantined: null,
  };
}

function cloneBucket(b: ScopeBucket): ScopeBucket {
  return {
    config: cloneLensOpticalConfig(b.config),
    updatedAt: b.updatedAt,
    undoStack: b.undoStack.map((e) => ({
      config: cloneLensOpticalConfig(e.config),
      updatedAt: e.updatedAt,
    })),
    redoStack: b.redoStack.map((e) => ({
      config: cloneLensOpticalConfig(e.config),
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
  metaCache = null;
}

function emit(): void {
  clearCaches();
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Serializes scopes as an entry array (`entries: [{ scopeKey, ... }]`) so all
 * 6 pollution keys (`__proto__`, `constructor`, `prototype`, `toString`, `valueOf`,
 * `hasOwnProperty`) round-trip losslessly with zero prototype mutation.
 */
function serializeStoragePayload(map: Map<string, ScopeBucket>): string {
  const entries: unknown[] = [];
  for (const [scopeKey, bucket] of map.entries()) {
    if (bucket.quarantined) {
      entries.push({
        scopeKey,
        __quarantined: true,
        raw: bucket.quarantined.raw,
        reason: bucket.quarantined.reason,
      });
    } else {
      entries.push({
        scopeKey,
        config: cloneLensOpticalConfig(bucket.config),
        updatedAt: bucket.updatedAt,
      });
    }
  }
  return JSON.stringify({
    schema: LENS_OPTICAL_CALIB_STORAGE_SCHEMA,
    entries,
  });
}

function readRawStorageSafely(storage: Storage): { ok: true; raw: string | null } | { ok: false } {
  try {
    return { ok: true, raw: storage.getItem(LENS_OPTICAL_CALIB_STORAGE_KEY) };
  } catch {
    return { ok: false };
  }
}

function quarantineRawEntry(
  target: Map<string, ScopeBucket>,
  scopeKey: string,
  raw: unknown,
  reason: string,
): void {
  const bucket = createEmptyBucket();
  bucket.quarantined = {
    __quarantined: true,
    raw,
    reason,
  };
  target.set(scopeKey, bucket);
}

export function hydrateLensOpticalFromStorage(): void {
  const storage = resolveStorage();
  if (!storage) return;
  hydrated = true;

  const readRes = readRawStorageSafely(storage);
  if (!readRes.ok) {
    storageCorrupted = true;
    corruptedRawCache = null;
    lastError = "保存領域の読み取りに失敗しました。既存データを保護したまま初期表示で続行します。";
    clearCaches();
    return;
  }
  if (readRes.raw === null || readRes.raw.trim() === "") {
    storageCorrupted = false;
    corruptedRawCache = null;
    clearCaches();
    return;
  }

  // Allow pollution keys inside string values (e.g., scopeKey: "__proto__") and __quarantined marker in entry objects
  const scanRes = scanStrictLensCalibJson(readRes.raw, {
    maxBytes: LENS_OPTICAL_MAX_STORAGE_BYTES,
    maxNodes: LENS_OPTICAL_MAX_STORAGE_NODES,
    maxDepth: LENS_OPTICAL_MAX_STORAGE_DEPTH,
    rejectQuarantined: false,
    allowPollutionKeys: false,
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
  if (!root || typeof root !== "object" || Array.isArray(root)) {
    storageCorrupted = true;
    corruptedRawCache = readRes.raw;
    buckets = new Map();
    lastError = "保存データのトップレベル構造が不正なため保護モードで起動しました。";
    clearCaches();
    return;
  }
  const rootObj = root as Record<string, unknown>;
  for (const key of Object.keys(rootObj)) {
    if (!ALLOWED_STORAGE_ENVELOPE_KEYS.has(key)) {
      storageCorrupted = true;
      corruptedRawCache = readRes.raw;
      buckets = new Map();
      lastError = `保存データに未知のトップレベル項目「${key}」が含まれるため保護モードで起動しました。`;
      clearCaches();
      return;
    }
  }
  if (rootObj.schema !== LENS_OPTICAL_CALIB_STORAGE_SCHEMA || !Array.isArray(rootObj.entries)) {
    storageCorrupted = true;
    corruptedRawCache = readRes.raw;
    buckets = new Map();
    lastError = "保存データの形式バージョンが不正なため保護モードで起動しました。";
    clearCaches();
    return;
  }

  const nextBuckets = new Map<string, ScopeBucket>();
  const seenScopes = new Set<string>();
  for (const item of rootObj.entries) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      storageCorrupted = true;
      corruptedRawCache = readRes.raw;
      buckets = new Map();
      lastError = "保存エントリの構造が不正なため保護モードで起動しました。";
      clearCaches();
      return;
    }
    const rec = item as Record<string, unknown>;
    const scopeKey = Object.hasOwn(rec, "scopeKey") ? rec.scopeKey : undefined;
    if (typeof scopeKey !== "string" || scopeKey.length === 0) {
      storageCorrupted = true;
      corruptedRawCache = readRes.raw;
      buckets = new Map();
      lastError = "保存エントリのスコープ識別子が不正なため保護モードで起動しました。";
      clearCaches();
      return;
    }
    if (seenScopes.has(scopeKey)) {
      storageCorrupted = true;
      corruptedRawCache = readRes.raw;
      buckets = new Map();
      lastError = "保存データ内に重複したスコープ識別子が検出されたため保護モードで起動しました。";
      clearCaches();
      return;
    }
    seenScopes.add(scopeKey);

    if (Object.hasOwn(rec, "__quarantined")) {
      const unknownQKey = Object.keys(rec).find((k) => !ALLOWED_QUARANTINE_ENTRY_KEYS.has(k));
      if (unknownQKey) {
        quarantineRawEntry(
          nextBuckets,
          scopeKey,
          item,
          `隔離エントリに未知の項目「${unknownQKey}」が含まれているため再隔離しました。`,
        );
      } else if (
        rec.__quarantined === true &&
        Object.hasOwn(rec, "raw") &&
        (!Object.hasOwn(rec, "reason") || typeof rec.reason === "string")
      ) {
        quarantineRawEntry(
          nextBuckets,
          scopeKey,
          rec.raw,
          typeof rec.reason === "string" && rec.reason.length > 0
            ? rec.reason
            : "保存データが破損しているため隔離しました。",
        );
      } else {
        quarantineRawEntry(
          nextBuckets,
          scopeKey,
          item,
          "隔離マーカー構造が不正なため隔離しました。",
        );
      }
      continue;
    }

    const unknownNKey = Object.keys(rec).find((k) => !ALLOWED_NORMAL_ENTRY_KEYS.has(k));
    if (unknownNKey) {
      quarantineRawEntry(
        nextBuckets,
        scopeKey,
        item,
        `保存データに未知の項目「${unknownNKey}」が含まれていたため隔離しました。`,
      );
      continue;
    }

    const cfgRes = validateLensOpticalConfig(Object.hasOwn(rec, "config") ? rec.config : undefined);
    if (!cfgRes.ok) {
      quarantineRawEntry(nextBuckets, scopeKey, item, cfgRes.error);
      continue;
    }
    const bucket = createEmptyBucket();
    bucket.config = cfgRes.value;
    bucket.updatedAt =
      typeof rec.updatedAt === "string" && rec.updatedAt.length > 0
        ? rec.updatedAt
        : DEFAULT_UPDATED_AT;
    nextBuckets.set(scopeKey, bucket);
  }

  buckets = nextBuckets;
  storageCorrupted = false;
  corruptedRawCache = null;
  lastError = null;
  clearCaches();
}

function ensureHydrated(): void {
  if (!hydrated) {
    hydrateLensOpticalFromStorage();
  }
}

function persistBuckets(nextBuckets: Map<string, ScopeBucket>): ValidationResult<true> {
  const storage = resolveStorage();
  if (!storage) {
    return { ok: true, value: true };
  }
  let serialized: string;
  try {
    serialized = serializeStoragePayload(nextBuckets);
  } catch {
    return { ok: false, error: "保存データの変換に失敗しました。" };
  }
  const byteLen = utf8ByteLength(serialized);
  if (byteLen > LENS_OPTICAL_MAX_STORAGE_BYTES) {
    return {
      ok: false,
      error: `合算保存サイズが上限（${LENS_OPTICAL_MAX_STORAGE_BYTES.toLocaleString()} B）を超えています（${byteLen.toLocaleString()} B）。`,
    };
  }
  try {
    storage.setItem(LENS_OPTICAL_CALIB_STORAGE_KEY, serialized);
    return { ok: true, value: true };
  } catch {
    return { ok: false, error: "保存領域への書き込みに失敗しました。" };
  }
}

function makeSnapshot(scopeKey: string): LensOpticalScopeSnapshot {
  const bucket = buckets.get(scopeKey);
  if (!bucket) {
    return {
      scopeKey,
      config: createDefaultLensOpticalConfig(),
      updatedAt: DEFAULT_UPDATED_AT,
      undoCount: 0,
      redoCount: 0,
      quarantined: false,
      quarantineReason: null,
      storageCorrupted,
      lastError,
    };
  }
  return {
    scopeKey,
    config: cloneLensOpticalConfig(bucket.config),
    updatedAt: bucket.updatedAt,
    undoCount: bucket.undoStack.length,
    redoCount: bucket.redoStack.length,
    quarantined: bucket.quarantined !== null,
    quarantineReason: bucket.quarantined?.reason ?? null,
    storageCorrupted,
    lastError,
  };
}

export function getLensOpticalSnapshot(scopeKey: string): LensOpticalScopeSnapshot {
  ensureHydrated();
  const cached = snapshotCache.get(scopeKey);
  if (cached) return cached;
  const snap = makeSnapshot(scopeKey);
  snapshotCache.set(scopeKey, snap);
  return snap;
}

export function getLensOpticalStoreMeta(): LensOpticalStoreMeta {
  ensureHydrated();
  if (metaCache) return metaCache;
  metaCache = {
    hydrated,
    storageCorrupted,
    lastError,
  };
  return metaCache;
}

export function subscribeLensOpticalStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLensOpticalScope(scopeKey: string): LensOpticalScopeSnapshot {
  return useSyncExternalStore(
    subscribeLensOpticalStore,
    () => getLensOpticalSnapshot(scopeKey),
    () => makeSnapshot(scopeKey),
  );
}

export function useLensOpticalStoreMeta(): LensOpticalStoreMeta {
  return useSyncExternalStore(
    subscribeLensOpticalStore,
    () => getLensOpticalStoreMeta(),
    () => ({ hydrated, storageCorrupted, lastError }),
  );
}

function commitScopeConfig(
  scopeKey: string,
  nextConfig: LensOpticalCalibConfig,
  opts?: { pushHistory?: boolean; updatedAt?: string },
): ValidationResult<LensOpticalCalibConfig> {
  ensureHydrated();
  if (storageCorrupted) {
    lastError =
      "保存データが破損保護モードのため通常書き込みをブロックしています。先に破損解除を行ってください。";
    emit();
    return { ok: false, error: lastError };
  }
  const currentBucket = buckets.get(scopeKey);
  if (currentBucket?.quarantined) {
    lastError =
      "このスコープは隔離保護中のため通常書き込みをブロックしています。先に隔離解除を行ってください。";
    emit();
    return { ok: false, error: lastError };
  }
  const validated = validateLensOpticalConfig(nextConfig);
  if (!validated.ok) {
    lastError = validated.error;
    emit();
    return validated;
  }

  const prevBucket = currentBucket ? cloneBucket(currentBucket) : createEmptyBucket();
  if (areLensOpticalConfigsEqual(prevBucket.config, validated.value)) {
    return { ok: true, value: cloneLensOpticalConfig(prevBucket.config) };
  }

  // 3-point rollback snapshot (memory buckets + history + error state)
  const prevBuckets = cloneBucketsMap(buckets);
  const prevLastError = lastError;

  const nextBuckets = cloneBucketsMap(buckets);
  const draft = nextBuckets.get(scopeKey) ?? createEmptyBucket();
  if (opts?.pushHistory !== false) {
    draft.undoStack.push({
      config: cloneLensOpticalConfig(prevBucket.config),
      updatedAt: prevBucket.updatedAt,
    });
    if (draft.undoStack.length > LENS_OPTICAL_UNDO_LIMIT) {
      draft.undoStack.splice(0, draft.undoStack.length - LENS_OPTICAL_UNDO_LIMIT);
    }
    draft.redoStack = [];
  }
  draft.config = cloneLensOpticalConfig(validated.value);
  draft.updatedAt = opts?.updatedAt ?? new Date().toISOString();
  nextBuckets.set(scopeKey, draft);

  const persistRes = persistBuckets(nextBuckets);
  if (!persistRes.ok) {
    // Full 3-point rollback (memory + history + lastError)
    buckets = prevBuckets;
    lastError = prevLastError;
    emit();
    return persistRes;
  }

  buckets = nextBuckets;
  lastError = null;
  emit();
  return { ok: true, value: cloneLensOpticalConfig(draft.config) };
}

export const lensOpticalCalibActions = {
  buildScopeKey: buildOpticalScopeKey,

  applyPreset(
    scopeKey: string,
    presetId: LensOpticalPresetId,
  ): ValidationResult<LensOpticalCalibConfig> {
    return commitScopeConfig(scopeKey, applyLensOpticalPreset(presetId), { pushHistory: true });
  },

  updateParam(
    scopeKey: string,
    key: LensOpticalNumericKey,
    raw: unknown,
  ): ValidationResult<LensOpticalCalibConfig> {
    ensureHydrated();
    const numRes = validateOpticalNumericParam(key, raw);
    if (!numRes.ok) {
      return numRes;
    }
    const cur = getLensOpticalSnapshot(scopeKey).config;
    return commitScopeConfig(
      scopeKey,
      { ...cur, presetId: "custom", [key]: numRes.value },
      { pushHistory: true },
    );
  },

  updateAutoCrop(scopeKey: string, autoCrop: boolean): ValidationResult<LensOpticalCalibConfig> {
    const cur = getLensOpticalSnapshot(scopeKey).config;
    return commitScopeConfig(
      scopeKey,
      { ...cur, autoCrop: Boolean(autoCrop) },
      { pushHistory: true },
    );
  },

  updateLabel(scopeKey: string, rawLabel: string): ValidationResult<LensOpticalCalibConfig> {
    const labelRes = validateOpticalLabel(rawLabel);
    if (!labelRes.ok) return labelRes;
    const cur = getLensOpticalSnapshot(scopeKey).config;
    return commitScopeConfig(scopeKey, { ...cur, label: labelRes.value }, { pushHistory: true });
  },

  replaceConfig(
    scopeKey: string,
    config: LensOpticalCalibConfig,
  ): ValidationResult<LensOpticalCalibConfig> {
    return commitScopeConfig(scopeKey, config, { pushHistory: true });
  },

  restoreDefaults(scopeKey: string): ValidationResult<LensOpticalCalibConfig> {
    return commitScopeConfig(scopeKey, createDefaultLensOpticalConfig(), { pushHistory: true });
  },

  undo(scopeKey: string): ValidationResult<LensOpticalCalibConfig> {
    ensureHydrated();
    if (storageCorrupted) {
      return { ok: false, error: "破損保護中のため取り消しできません。" };
    }
    const cur = buckets.get(scopeKey);
    if (!cur || cur.quarantined || cur.undoStack.length === 0) {
      return { ok: false, error: "取り消せる履歴がありません。" };
    }
    const prevBuckets = cloneBucketsMap(buckets);
    const prevLastError = lastError;
    const nextBuckets = cloneBucketsMap(buckets);
    const target = nextBuckets.get(scopeKey);
    if (!target) return { ok: false, error: "対象スコープが見つかりません。" };
    const popped = target.undoStack.pop();
    if (!popped) return { ok: false, error: "取り消せる履歴がありません。" };
    target.redoStack.push({
      config: cloneLensOpticalConfig(target.config),
      updatedAt: target.updatedAt,
    });
    if (target.redoStack.length > LENS_OPTICAL_UNDO_LIMIT) {
      target.redoStack.splice(0, target.redoStack.length - LENS_OPTICAL_UNDO_LIMIT);
    }
    target.config = cloneLensOpticalConfig(popped.config);
    target.updatedAt = popped.updatedAt;

    const persistRes = persistBuckets(nextBuckets);
    if (!persistRes.ok) {
      buckets = prevBuckets;
      lastError = prevLastError;
      emit();
      return persistRes;
    }
    buckets = nextBuckets;
    lastError = null;
    emit();
    return { ok: true, value: cloneLensOpticalConfig(target.config) };
  },

  redo(scopeKey: string): ValidationResult<LensOpticalCalibConfig> {
    ensureHydrated();
    if (storageCorrupted) {
      return { ok: false, error: "破損保護中のためやり直しできません。" };
    }
    const cur = buckets.get(scopeKey);
    if (!cur || cur.quarantined || cur.redoStack.length === 0) {
      return { ok: false, error: "やり直せる履歴がありません。" };
    }
    const prevBuckets = cloneBucketsMap(buckets);
    const prevLastError = lastError;
    const nextBuckets = cloneBucketsMap(buckets);
    const target = nextBuckets.get(scopeKey);
    if (!target) return { ok: false, error: "対象スコープが見つかりません。" };
    const popped = target.redoStack.pop();
    if (!popped) return { ok: false, error: "やり直せる履歴がありません。" };
    target.undoStack.push({
      config: cloneLensOpticalConfig(target.config),
      updatedAt: target.updatedAt,
    });
    if (target.undoStack.length > LENS_OPTICAL_UNDO_LIMIT) {
      target.undoStack.splice(0, target.undoStack.length - LENS_OPTICAL_UNDO_LIMIT);
    }
    target.config = cloneLensOpticalConfig(popped.config);
    target.updatedAt = popped.updatedAt;

    const persistRes = persistBuckets(nextBuckets);
    if (!persistRes.ok) {
      buckets = prevBuckets;
      lastError = prevLastError;
      emit();
      return persistRes;
    }
    buckets = nextBuckets;
    lastError = null;
    emit();
    return { ok: true, value: cloneLensOpticalConfig(target.config) };
  },

  clearScopeQuarantine(scopeKey: string): ValidationResult<true> {
    ensureHydrated();
    const cur = buckets.get(scopeKey);
    if (!cur?.quarantined) return { ok: true, value: true };
    const prevBuckets = cloneBucketsMap(buckets);
    const prevLastError = lastError;

    const nextBuckets = cloneBucketsMap(buckets);
    nextBuckets.set(scopeKey, createEmptyBucket());

    const persistRes = persistBuckets(nextBuckets);
    if (!persistRes.ok) {
      // 3-point rollback (memory + history + lastError)
      buckets = prevBuckets;
      lastError = prevLastError;
      emit();
      return persistRes;
    }
    buckets = nextBuckets;
    lastError = null;
    emit();
    return { ok: true, value: true };
  },

  clearTopLevelCorruption(): ValidationResult<true> {
    ensureHydrated();
    const prevBuckets = cloneBucketsMap(buckets);
    const prevCorrupted = storageCorrupted;
    const prevRaw = corruptedRawCache;
    const prevLastError = lastError;

    const storage = resolveStorage();
    if (storage) {
      try {
        storage.removeItem(LENS_OPTICAL_CALIB_STORAGE_KEY);
      } catch {
        // Full 3-point rollback (memory + history/corruption + lastError)
        buckets = prevBuckets;
        storageCorrupted = prevCorrupted;
        corruptedRawCache = prevRaw;
        lastError = prevLastError;
        emit();
        return { ok: false, error: "破損データの削除に失敗しました。元状態を保持しています。" };
      }
    }

    buckets = new Map();
    storageCorrupted = false;
    corruptedRawCache = null;
    lastError = null;
    emit();
    return { ok: true, value: true };
  },

  /** Test helper: resets store in-memory state cleanly (without touching localStorage unless requested). */
  resetForTest(rehydrate = false): void {
    hydrated = false;
    storageCorrupted = false;
    corruptedRawCache = null;
    lastError = null;
    buckets = new Map();
    clearCaches();
    if (rehydrate) {
      hydrateLensOpticalFromStorage();
      emit();
    }
  },
};
