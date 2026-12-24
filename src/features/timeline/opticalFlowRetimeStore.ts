import {
  areOpticalFlowSettingsEqual,
  createDefaultOpticalFlowSettings,
  MAX_STORAGE_JSON_BYTES,
  type OpticalFlowRetimeSettings,
  STORAGE_JSON_LIMITS,
  utf8ByteLength,
  validateAndParseStrictJson,
  validateOpticalFlowSettingsObject,
} from "./opticalFlowRetimeEngine";

export const OPTICAL_FLOW_STORAGE_KEY = "shitateya.opticalFlowRetime.v1" as const;
export const OPTICAL_FLOW_STORAGE_SCHEMA = "shitateya.opticalFlowRetimeStorage.v1" as const;
export const OPTICAL_FLOW_STORAGE_VERSION = 1 as const;
export const MAX_OPTICAL_FLOW_HISTORY = 50;
export const DEFAULT_PROJECT_SCOPE_ID = "default-project" as const;
export const DEFAULT_CLIP_SCOPE_ID = "default-clip" as const;

const QUARANTINE_MARKER_KEY = "__quarantined";
const DANGEROUS_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

export interface OpticalFlowScopeSnapshot {
  readonly scopeKey: string;
  readonly settings: OpticalFlowRetimeSettings;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly historyDepth: number;
  readonly futureDepth: number;
  readonly corrupted: boolean;
  readonly quarantined: boolean;
  readonly globalCorrupted: boolean;
  readonly errorMessage: string | null;
}

export interface OpticalFlowStoreMutationResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly rolledBack: boolean;
  readonly message: string;
}

interface InternalScopeBucket {
  settings: OpticalFlowRetimeSettings;
  past: OpticalFlowRetimeSettings[];
  future: OpticalFlowRetimeSettings[];
  corrupted: boolean;
  quarantined: boolean;
  rawQuarantinedValue?: unknown;
  errorMessage: string | null;
}

function normalizeScopePart(raw: string | undefined, fallback: string): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (trimmed.length === 0 || DANGEROUS_KEYS.has(trimmed)) return fallback;
  return trimmed;
}

export function makeOpticalFlowScopeKey(
  projectId: string | undefined,
  clipId: string | undefined,
): string {
  const proj = normalizeScopePart(projectId, DEFAULT_PROJECT_SCOPE_ID);
  const clip = normalizeScopePart(clipId, DEFAULT_CLIP_SCOPE_ID);
  return `${encodeURIComponent(proj)}::${encodeURIComponent(clip)}`;
}

function defaultBucket(): InternalScopeBucket {
  return {
    settings: createDefaultOpticalFlowSettings(),
    past: [],
    future: [],
    corrupted: false,
    quarantined: false,
    errorMessage: null,
  };
}

function cloneBucketMap(
  source: Map<string, InternalScopeBucket>,
): Map<string, InternalScopeBucket> {
  const copy = new Map<string, InternalScopeBucket>();
  for (const [k, v] of source.entries()) {
    copy.set(k, {
      settings: { ...v.settings },
      past: v.past.map((item) => ({ ...item })),
      future: v.future.map((item) => ({ ...item })),
      corrupted: v.corrupted,
      quarantined: v.quarantined,
      rawQuarantinedValue: v.rawQuarantinedValue,
      errorMessage: v.errorMessage,
    });
  }
  return copy;
}

function getStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (
      typeof globalThis !== "undefined" &&
      "localStorage" in globalThis &&
      globalThis.localStorage
    ) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function createOpticalFlowRetimeStore() {
  let hydrated = false;
  let globalCorrupted = false;
  let globalCorruptMessage: string | null = null;
  let lastRawStorageText: string | null = null;
  let buckets = new Map<string, InternalScopeBucket>();
  let snapshotCache = new Map<string, OpticalFlowScopeSnapshot>();
  const pinnedCorruptKeys = new Set<string>();
  const listeners = new Set<() => void>();

  const emit = () => {
    snapshotCache = new Map();
    for (const listener of listeners) {
      listener();
    }
  };

  const readStorageRaw = (
    storage: Storage,
  ):
    | { readonly ok: true; readonly raw: string | null }
    | { readonly ok: false; readonly raw: null } => {
    try {
      return { ok: true, raw: storage.getItem(OPTICAL_FLOW_STORAGE_KEY) };
    } catch {
      return { ok: false, raw: null };
    }
  };

  const hydrateFromStorage = (): void => {
    if (hydrated) return;
    const storage = getStorage();
    // SSR guard: never mark hydrated when storage is unavailable
    if (!storage) return;
    hydrated = true;

    const readRes = readStorageRaw(storage);
    if (!readRes.ok) {
      globalCorrupted = true;
      globalCorruptMessage = "保存領域の読み取りに失敗したため既定値で安全動作中です。";
      lastRawStorageText = null;
      snapshotCache = new Map();
      return;
    }

    if (readRes.raw === null) {
      globalCorrupted = false;
      globalCorruptMessage = null;
      lastRawStorageText = null;
      buckets = new Map();
      snapshotCache = new Map();
      return;
    }

    lastRawStorageText = readRes.raw;
    const parsed = validateAndParseStrictJson(readRes.raw, STORAGE_JSON_LIMITS);
    if (
      !parsed.ok ||
      !parsed.value ||
      typeof parsed.value !== "object" ||
      Array.isArray(parsed.value)
    ) {
      globalCorrupted = true;
      globalCorruptMessage = parsed.ok
        ? "保存形式が不正なため既存生データを保護し、既定値で動作中です。"
        : `保存データが破損しているため保護しました: ${parsed.message}`;
      snapshotCache = new Map();
      return;
    }

    const root = parsed.value as Record<string, unknown>;
    if (
      root.schema !== OPTICAL_FLOW_STORAGE_SCHEMA ||
      root.version !== OPTICAL_FLOW_STORAGE_VERSION ||
      !root.scopes ||
      typeof root.scopes !== "object" ||
      Array.isArray(root.scopes)
    ) {
      globalCorrupted = true;
      globalCorruptMessage = "保存データのスキーマまたは版数が一致しないため保護しました。";
      snapshotCache = new Map();
      return;
    }

    const nextBuckets = new Map<string, InternalScopeBucket>();
    const scopes = root.scopes as Record<string, unknown>;
    const keys = Object.keys(scopes);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      if (DANGEROUS_KEYS.has(key) || key === QUARANTINE_MARKER_KEY) {
        pinnedCorruptKeys.add(key);
        continue;
      }
      const entry = scopes[key];
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        pinnedCorruptKeys.add(key);
        nextBuckets.set(key, {
          ...defaultBucket(),
          corrupted: true,
          quarantined: true,
          rawQuarantinedValue: entry,
          errorMessage: "このクリップの保存データが破損しているため隔離しました。",
        });
        continue;
      }
      const entryRec = entry as Record<string, unknown>;
      if (entryRec[QUARANTINE_MARKER_KEY] === true) {
        pinnedCorruptKeys.add(key);
        nextBuckets.set(key, {
          ...defaultBucket(),
          corrupted: true,
          quarantined: true,
          rawQuarantinedValue: entryRec.raw ?? null,
          errorMessage: "このクリップの保存データは隔離中です（既定値で動作中）。",
        });
        continue;
      }
      const validated = validateOpticalFlowSettingsObject(entryRec.settings, {
        rejectQuarantined: true,
      });
      if (!validated.ok) {
        pinnedCorruptKeys.add(key);
        nextBuckets.set(key, {
          ...defaultBucket(),
          corrupted: true,
          quarantined: true,
          rawQuarantinedValue: entryRec,
          errorMessage: `このクリップの設定が不正なため隔離しました（${validated.message}）。`,
        });
        continue;
      }
      nextBuckets.set(key, {
        settings: validated.settings,
        past: [],
        future: [],
        corrupted: false,
        quarantined: false,
        errorMessage: null,
      });
    }

    globalCorrupted = false;
    globalCorruptMessage = null;
    buckets = nextBuckets;
    snapshotCache = new Map();
  };

  const ensureBucket = (scopeKey: string): InternalScopeBucket => {
    let bucket = buckets.get(scopeKey);
    if (!bucket) {
      bucket = defaultBucket();
      buckets.set(scopeKey, bucket);
    }
    return bucket;
  };

  const serializeBuckets = (source: Map<string, InternalScopeBucket>): string => {
    const serializedScopes = Object.create(null) as Record<string, unknown>;
    for (const [k, v] of source.entries()) {
      if (DANGEROUS_KEYS.has(k) || k === QUARANTINE_MARKER_KEY) continue;
      if (v.quarantined && v.corrupted) {
        serializedScopes[k] = {
          [QUARANTINE_MARKER_KEY]: true,
          raw: v.rawQuarantinedValue ?? null,
        };
      } else {
        serializedScopes[k] = {
          settings: v.settings,
          updatedAtIso: new Date().toISOString(),
        };
      }
    }
    return JSON.stringify({
      schema: OPTICAL_FLOW_STORAGE_SCHEMA,
      version: OPTICAL_FLOW_STORAGE_VERSION,
      scopes: serializedScopes,
    });
  };

  const persistWithRollback = (
    storage: Storage | null,
    nextBuckets: Map<string, InternalScopeBucket>,
    prevBuckets: Map<string, InternalScopeBucket>,
    prevReadOk: boolean,
    prevRawText: string | null,
    prevGlobalCorrupted: boolean,
    prevGlobalMessage: string | null,
  ): { readonly ok: boolean; readonly rolledBack: boolean; readonly rawAfter: string | null } => {
    if (!storage) {
      // In-memory SSR-safe update without throwing
      return { ok: true, rolledBack: false, rawAfter: null };
    }
    // Preserve top-level corrupted raw data rather than silently overwriting it
    if (prevGlobalCorrupted) {
      return { ok: false, rolledBack: false, rawAfter: prevRawText };
    }

    let payload: string;
    try {
      payload = serializeBuckets(nextBuckets);
      if (utf8ByteLength(payload) > MAX_STORAGE_JSON_BYTES) {
        throw new Error("storage payload exceeds 4 MiB limit");
      }
    } catch {
      buckets = prevBuckets;
      globalCorrupted = prevGlobalCorrupted;
      globalCorruptMessage = prevGlobalMessage;
      snapshotCache = new Map();
      return { ok: false, rolledBack: true, rawAfter: prevRawText };
    }

    try {
      storage.setItem(OPTICAL_FLOW_STORAGE_KEY, payload);
      const verify = storage.getItem(OPTICAL_FLOW_STORAGE_KEY);
      if (verify !== payload) {
        throw new Error("storage readback mismatch");
      }
      return { ok: true, rolledBack: false, rawAfter: payload };
    } catch {
      // 3-point rollback: memory + snapshot cache + storage (preserving corrupted raw if prevReadOk was false)
      buckets = prevBuckets;
      globalCorrupted = prevGlobalCorrupted;
      globalCorruptMessage = prevGlobalMessage;
      snapshotCache = new Map();
      if (prevReadOk) {
        try {
          if (prevRawText === null) {
            storage.removeItem(OPTICAL_FLOW_STORAGE_KEY);
          } else {
            storage.setItem(OPTICAL_FLOW_STORAGE_KEY, prevRawText);
          }
        } catch {
          // Best-effort storage restoration; memory rollback already completed.
        }
      }
      return { ok: false, rolledBack: true, rawAfter: prevRawText };
    }
  };

  const commitMutation = (
    projectId: string | undefined,
    clipId: string | undefined,
    mutator: (bucket: InternalScopeBucket) => {
      readonly next: InternalScopeBucket;
      readonly changed: boolean;
    },
    successMessage: string,
  ): OpticalFlowStoreMutationResult => {
    // Always complete hydration BEFORE capturing rollback state.
    hydrateFromStorage();
    const storage = getStorage();
    const scopeKey = makeOpticalFlowScopeKey(projectId, clipId);
    const prevBuckets = cloneBucketMap(buckets);
    const prevGlobalCorrupted = globalCorrupted;
    const prevGlobalMessage = globalCorruptMessage;
    const readRes = storage ? readStorageRaw(storage) : { ok: true as const, raw: null };
    const prevReadOk = readRes.ok;
    const prevRawText = readRes.ok ? readRes.raw : lastRawStorageText;

    const current = ensureBucket(scopeKey);
    const { next, changed } = mutator(current);
    if (!changed) {
      return { ok: true, changed: false, rolledBack: false, message: "変更はありません。" };
    }

    if (prevGlobalCorrupted) {
      return {
        ok: false,
        changed: false,
        rolledBack: false,
        message: "保存データが全体破損中のため、元データ保護のため上書き保存を停止しています。",
      };
    }

    buckets.set(scopeKey, next);
    const persistRes = persistWithRollback(
      storage,
      buckets,
      prevBuckets,
      prevReadOk,
      prevRawText,
      prevGlobalCorrupted,
      prevGlobalMessage,
    );
    if (!persistRes.ok) {
      emit();
      return {
        ok: false,
        changed: false,
        rolledBack: persistRes.rolledBack,
        message: "設定の保存に失敗したため変更を巻き戻しました。",
      };
    }
    if (persistRes.rawAfter !== null) {
      lastRawStorageText = persistRes.rawAfter;
    }
    emit();
    return { ok: true, changed: true, rolledBack: false, message: successMessage };
  };

  const getSnapshot = (
    projectId: string | undefined,
    clipId: string | undefined,
  ): OpticalFlowScopeSnapshot => {
    hydrateFromStorage();
    const scopeKey = makeOpticalFlowScopeKey(projectId, clipId);
    const cached = snapshotCache.get(scopeKey);
    if (cached) return cached;
    const bucket = buckets.get(scopeKey) ?? defaultBucket();
    const snap: OpticalFlowScopeSnapshot = {
      scopeKey,
      settings: bucket.settings,
      canUndo: bucket.past.length > 0,
      canRedo: bucket.future.length > 0,
      historyDepth: bucket.past.length,
      futureDepth: bucket.future.length,
      corrupted: bucket.corrupted,
      quarantined: bucket.quarantined,
      globalCorrupted,
      errorMessage: globalCorrupted ? globalCorruptMessage : bucket.errorMessage,
    };
    snapshotCache.set(scopeKey, snap);
    return snap;
  };

  const updateSettings = (
    projectId: string | undefined,
    clipId: string | undefined,
    nextSettings: OpticalFlowRetimeSettings,
    message = "設定を更新しました。",
  ): OpticalFlowStoreMutationResult => {
    const validated = validateOpticalFlowSettingsObject(nextSettings, {
      rejectQuarantined: true,
    });
    if (!validated.ok) {
      return { ok: false, changed: false, rolledBack: false, message: validated.message };
    }
    const result = commitMutation(
      projectId,
      clipId,
      (bucket) => {
        if (
          !bucket.quarantined &&
          areOpticalFlowSettingsEqual(bucket.settings, validated.settings)
        ) {
          return { next: bucket, changed: false };
        }
        const nextPast = [...bucket.past, { ...bucket.settings }].slice(-MAX_OPTICAL_FLOW_HISTORY);
        return {
          changed: true,
          next: {
            settings: validated.settings,
            past: nextPast,
            future: [],
            corrupted: false,
            quarantined: false,
            errorMessage: null,
          },
        };
      },
      message,
    );
    if (result.ok && result.changed) {
      pinnedCorruptKeys.delete(makeOpticalFlowScopeKey(projectId, clipId));
    }
    return result;
  };

  const undo = (
    projectId: string | undefined,
    clipId: string | undefined,
  ): OpticalFlowStoreMutationResult =>
    commitMutation(
      projectId,
      clipId,
      (bucket) => {
        if (bucket.past.length === 0) return { next: bucket, changed: false };
        const previous = bucket.past[bucket.past.length - 1];
        return {
          changed: true,
          next: {
            ...bucket,
            settings: previous,
            past: bucket.past.slice(0, -1),
            future: [{ ...bucket.settings }, ...bucket.future].slice(0, MAX_OPTICAL_FLOW_HISTORY),
          },
        };
      },
      "変更を元に戻しました。",
    );

  const redo = (
    projectId: string | undefined,
    clipId: string | undefined,
  ): OpticalFlowStoreMutationResult =>
    commitMutation(
      projectId,
      clipId,
      (bucket) => {
        if (bucket.future.length === 0) return { next: bucket, changed: false };
        const restored = bucket.future[0];
        return {
          changed: true,
          next: {
            ...bucket,
            settings: restored,
            past: [...bucket.past, { ...bucket.settings }].slice(-MAX_OPTICAL_FLOW_HISTORY),
            future: bucket.future.slice(1),
          },
        };
      },
      "変更をやり直しました。",
    );

  const resetScope = (
    projectId: string | undefined,
    clipId: string | undefined,
  ): OpticalFlowStoreMutationResult =>
    updateSettings(
      projectId,
      clipId,
      createDefaultOpticalFlowSettings(),
      "設定を既定値へ戻しました。",
    );

  const clearScopeQuarantine = (
    projectId: string | undefined,
    clipId: string | undefined,
  ): OpticalFlowStoreMutationResult => {
    const scopeKey = makeOpticalFlowScopeKey(projectId, clipId);
    const result = commitMutation(
      projectId,
      clipId,
      (bucket) => {
        if (!bucket.quarantined && !bucket.corrupted) return { next: bucket, changed: false };
        return {
          changed: true,
          next: defaultBucket(),
        };
      },
      "隔離を解除し、既定値で再初期化しました。",
    );
    if (result.ok) {
      pinnedCorruptKeys.delete(scopeKey);
    }
    return result;
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const getPinnedCorruptKeys = (): ReadonlySet<string> => new Set(pinnedCorruptKeys);

  const resetStoreForTests = (): void => {
    hydrated = false;
    globalCorrupted = false;
    globalCorruptMessage = null;
    lastRawStorageText = null;
    buckets = new Map();
    snapshotCache = new Map();
    pinnedCorruptKeys.clear();
  };

  return {
    getSnapshot,
    subscribe,
    updateSettings,
    undo,
    redo,
    resetScope,
    clearScopeQuarantine,
    getPinnedCorruptKeys,
    hydrateFromStorage,
    resetStoreForTests,
  };
}

export const opticalFlowRetimeStore = createOpticalFlowRetimeStore();
