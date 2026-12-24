import {
  areCinemaRackFocusSettingsEqual,
  type CinemaRackFocusSettings,
  cloneCinemaRackFocusSettings,
  createDefaultCinemaRackFocusSettings,
  FORBIDDEN_JSON_KEYS,
  MAX_STORAGE_JSON_BYTES,
  STORAGE_JSON_LIMITS,
  scanStrictJsonText,
  utf8ByteLength,
  validateCinemaRackFocusSettingsObject,
} from "./cinemaRackFocusEngine";

export const CINEMA_RACK_FOCUS_STORAGE_KEY = "shitateya.cinemaRackFocus.v1" as const;
export const CINEMA_RACK_FOCUS_STORAGE_SCHEMA = "shitateya.cinemaRackFocusStorage.v1" as const;
export const CINEMA_RACK_FOCUS_STORAGE_VERSION = 1 as const;
export const MAX_CINEMA_RACK_FOCUS_HISTORY = 50;
export const DEFAULT_PROJECT_SCOPE_ID = "default-project" as const;
export const DEFAULT_CLIP_SCOPE_ID = "default-clip" as const;

export interface CinemaRackFocusScopeSnapshot {
  readonly scopeKey: string;
  readonly hasSavedScope: boolean;
  readonly settings: CinemaRackFocusSettings;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly historyDepth: number;
  readonly futureDepth: number;
  readonly corrupted: boolean;
  readonly quarantined: boolean;
  readonly globalCorrupted: boolean;
  readonly errorMessage: string | null;
}

export interface CinemaRackFocusMutationResult {
  readonly ok: boolean;
  readonly changed: boolean;
  readonly rolledBack: boolean;
  readonly message: string;
}

interface InternalScopeBucket {
  settings: CinemaRackFocusSettings;
  past: CinemaRackFocusSettings[];
  future: CinemaRackFocusSettings[];
  corrupted: boolean;
  quarantined: boolean;
  rawQuarantinedValue?: unknown;
  reason?: string;
  errorMessage: string | null;
}

function normalizeScopePart(raw: string | null | undefined, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return fallback;
  return trimmed;
}

/**
 * Reversible scope key using JSON tuple serialization so project/clip IDs
 * with delimiters (`::`, `/`, etc.) or polluted names never collide.
 */
export function makeCinemaRackFocusScopeKey(
  projectId: string | null | undefined,
  clipId: string | null | undefined,
): string {
  const proj = normalizeScopePart(projectId, DEFAULT_PROJECT_SCOPE_ID);
  const clip = normalizeScopePart(clipId, DEFAULT_CLIP_SCOPE_ID);
  return JSON.stringify([proj, clip]);
}

function defaultBucket(): InternalScopeBucket {
  return {
    settings: createDefaultCinemaRackFocusSettings(),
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
  for (const [key, bucket] of source.entries()) {
    copy.set(key, {
      settings: cloneCinemaRackFocusSettings(bucket.settings),
      past: bucket.past.map((item) => cloneCinemaRackFocusSettings(item)),
      future: bucket.future.map((item) => cloneCinemaRackFocusSettings(item)),
      corrupted: bucket.corrupted,
      quarantined: bucket.quarantined,
      rawQuarantinedValue: bucket.rawQuarantinedValue,
      reason: bucket.reason,
      errorMessage: bucket.errorMessage,
    });
  }
  return copy;
}

function readOwn(rec: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(rec, key) ? rec[key] : undefined;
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

function createCinemaRackFocusStore() {
  let hydrated = false;
  let globalCorrupted = false;
  let globalCorruptMessage: string | null = null;
  let lastRawStorageText: string | null = null;
  let buckets = new Map<string, InternalScopeBucket>();
  let snapshotCache = new Map<string, CinemaRackFocusScopeSnapshot>();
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
      return { ok: true, raw: storage.getItem(CINEMA_RACK_FOCUS_STORAGE_KEY) };
    } catch {
      return { ok: false, raw: null };
    }
  };

  const parseEntryArray = (
    entries: unknown[],
  ):
    | { readonly ok: true; readonly buckets: Map<string, InternalScopeBucket> }
    | { readonly ok: false; readonly message: string } => {
    const nextBuckets = new Map<string, InternalScopeBucket>();
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return { ok: false, message: `保存エントリ #${i + 1} がオブジェクト形式ではありません。` };
      }
      const rec = entry as Record<string, unknown>;
      const scopeKey = readOwn(rec, "scopeKey");
      if (typeof scopeKey !== "string" || scopeKey.length === 0) {
        return { ok: false, message: `保存エントリ #${i + 1} のスコープ識別子が不正です。` };
      }
      if (readOwn(rec, "quarantined") === true) {
        const reason =
          typeof readOwn(rec, "reason") === "string"
            ? (readOwn(rec, "reason") as string)
            : "破損データのため隔離されています。";
        nextBuckets.set(scopeKey, {
          ...defaultBucket(),
          corrupted: true,
          quarantined: true,
          rawQuarantinedValue: Object.hasOwn(rec, "raw") ? rec.raw : null,
          reason,
          errorMessage: `このクリップの保存データは隔離中です（${reason}）。通常操作は停止しています。`,
        });
        continue;
      }
      const validated = validateCinemaRackFocusSettingsObject(readOwn(rec, "settings"));
      if (!validated.ok) {
        nextBuckets.set(scopeKey, {
          ...defaultBucket(),
          corrupted: true,
          quarantined: true,
          rawQuarantinedValue: rec,
          reason: validated.message,
          errorMessage: `このクリップの保存データが不正なため隔離しました（${validated.message}）。通常操作は停止しています。`,
        });
        continue;
      }
      nextBuckets.set(scopeKey, {
        settings: validated.settings,
        past: [],
        future: [],
        corrupted: false,
        quarantined: false,
        errorMessage: null,
      });
    }
    return { ok: true, buckets: nextBuckets };
  };

  const hydrateFromStorage = (): void => {
    if (hydrated) return;
    const storage = getStorage();
    // Unhydrated SSR protection: never mark hydrated when storage is unavailable.
    if (!storage) return;
    hydrated = true;

    const readRes = readStorageRaw(storage);
    if (!readRes.ok) {
      globalCorrupted = true;
      globalCorruptMessage =
        "保存領域の読み取りに失敗したため、元データを保護して通常操作を停止しています。";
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
    const parsed = scanStrictJsonText(readRes.raw, STORAGE_JSON_LIMITS);
    if (
      !parsed.ok ||
      !parsed.value ||
      typeof parsed.value !== "object" ||
      Array.isArray(parsed.value)
    ) {
      globalCorrupted = true;
      globalCorruptMessage = parsed.ok
        ? "保存データの形式が不正なため保護しました。明示解除するまで通常操作を停止します。"
        : `保存データが破損しているため保護しました: ${parsed.message}`;
      snapshotCache = new Map();
      return;
    }

    const root = parsed.value as Record<string, unknown>;
    if (
      readOwn(root, "schema") !== CINEMA_RACK_FOCUS_STORAGE_SCHEMA ||
      readOwn(root, "version") !== CINEMA_RACK_FOCUS_STORAGE_VERSION
    ) {
      globalCorrupted = true;
      globalCorruptMessage =
        "保存データのスキーマまたは版数が一致しないため保護しました。明示解除するまで通常操作を停止します。";
      snapshotCache = new Map();
      return;
    }

    const rawEntries = readOwn(root, "entries");
    if (!Array.isArray(rawEntries)) {
      globalCorrupted = true;
      globalCorruptMessage =
        "保存データのエントリ配列が欠落しているため保護しました。明示解除するまで通常操作を停止します。";
      snapshotCache = new Map();
      return;
    }

    const parsedEntries = parseEntryArray(rawEntries);
    if (!parsedEntries.ok) {
      globalCorrupted = true;
      globalCorruptMessage = `保存データが破損しているため保護しました: ${parsedEntries.message}`;
      snapshotCache = new Map();
      return;
    }

    globalCorrupted = false;
    globalCorruptMessage = null;
    buckets = parsedEntries.buckets;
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

  /**
   * Array-based serialization ensures polluted scope keys (__proto__, constructor,
   * prototype, hasOwnProperty, toString, valueOf) never appear as JSON object keys,
   * and quarantined records never emit nested `__quarantined` markers.
   */
  const serializeBuckets = (source: Map<string, InternalScopeBucket>): string => {
    const entries: Record<string, unknown>[] = [];
    for (const [scopeKey, bucket] of source.entries()) {
      if (bucket.quarantined && bucket.corrupted) {
        const qEntry = Object.create(null) as Record<string, unknown>;
        qEntry.scopeKey = scopeKey;
        qEntry.quarantined = true;
        qEntry.reason = bucket.reason ?? "破損データのため隔離されています。";
        qEntry.raw = bucket.rawQuarantinedValue ?? null;
        entries.push(qEntry);
      } else {
        const okEntry = Object.create(null) as Record<string, unknown>;
        okEntry.scopeKey = scopeKey;
        okEntry.settings = bucket.settings;
        okEntry.updatedAtIso = new Date().toISOString();
        entries.push(okEntry);
      }
    }
    const root = Object.create(null) as Record<string, unknown>;
    root.schema = CINEMA_RACK_FOCUS_STORAGE_SCHEMA;
    root.version = CINEMA_RACK_FOCUS_STORAGE_VERSION;
    root.entries = entries;
    return JSON.stringify(root);
  };

  const restoreMemory = (
    prevBuckets: Map<string, InternalScopeBucket>,
    prevGlobalCorrupted: boolean,
    prevGlobalMessage: string | null,
    prevLastRaw: string | null,
  ) => {
    buckets = prevBuckets;
    globalCorrupted = prevGlobalCorrupted;
    globalCorruptMessage = prevGlobalMessage;
    lastRawStorageText = prevLastRaw;
    snapshotCache = new Map();
  };

  const persistWithRollback = (
    storage: Storage | null,
    nextBuckets: Map<string, InternalScopeBucket>,
    prevBuckets: Map<string, InternalScopeBucket>,
    prevReadOk: boolean,
    prevRawText: string | null,
    prevGlobalCorrupted: boolean,
    prevGlobalMessage: string | null,
    prevLastRaw: string | null,
    options?: { readonly allowClearGlobal?: boolean },
  ): { readonly ok: boolean; readonly rolledBack: boolean; readonly rawAfter: string | null } => {
    if (!storage) {
      return { ok: true, rolledBack: false, rawAfter: null };
    }
    if (prevGlobalCorrupted && !options?.allowClearGlobal) {
      return { ok: false, rolledBack: false, rawAfter: prevLastRaw };
    }

    let payload: string;
    try {
      payload = serializeBuckets(nextBuckets);
      if (utf8ByteLength(payload) > MAX_STORAGE_JSON_BYTES) {
        throw new Error("storage payload exceeds 4 MiB");
      }
    } catch {
      restoreMemory(prevBuckets, prevGlobalCorrupted, prevGlobalMessage, prevLastRaw);
      return { ok: false, rolledBack: true, rawAfter: prevLastRaw };
    }

    try {
      storage.setItem(CINEMA_RACK_FOCUS_STORAGE_KEY, payload);
      const readback = storage.getItem(CINEMA_RACK_FOCUS_STORAGE_KEY);
      if (readback !== payload) {
        throw new Error("storage readback mismatch");
      }
      return { ok: true, rolledBack: false, rawAfter: payload };
    } catch {
      // 3-point rollback: (1) memory state, (2) snapshotCache, (3) localStorage data.
      restoreMemory(prevBuckets, prevGlobalCorrupted, prevGlobalMessage, prevLastRaw);
      if (prevReadOk) {
        try {
          if (prevRawText === null) {
            storage.removeItem(CINEMA_RACK_FOCUS_STORAGE_KEY);
          } else {
            storage.setItem(CINEMA_RACK_FOCUS_STORAGE_KEY, prevRawText);
          }
        } catch {
          // Best-effort storage restoration after memory/cache rollback.
        }
      }
      return { ok: false, rolledBack: true, rawAfter: prevLastRaw };
    }
  };

  const commitNormalMutation = (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    mutator: (bucket: InternalScopeBucket) => {
      readonly next: InternalScopeBucket;
      readonly changed: boolean;
    },
    successMessage: string,
  ): CinemaRackFocusMutationResult => {
    hydrateFromStorage();
    const scopeKey = makeCinemaRackFocusScopeKey(projectId, clipId);
    if (globalCorrupted) {
      return {
        ok: false,
        changed: false,
        rolledBack: false,
        message: "保存データが全体破損中のため通常操作を停止しています。明示的に解除してください。",
      };
    }

    const currentExisting = buckets.get(scopeKey);
    if (currentExisting?.quarantined || currentExisting?.corrupted) {
      return {
        ok: false,
        changed: false,
        rolledBack: false,
        message:
          "このクリップは隔離中のため通常操作を停止しています。先に隔離解除を実行してください。",
      };
    }

    const storage = getStorage();
    const prevBuckets = cloneBucketMap(buckets);
    const prevGlobalCorrupted = globalCorrupted;
    const prevGlobalMessage = globalCorruptMessage;
    const prevLastRaw = lastRawStorageText;
    const readRes = storage ? readStorageRaw(storage) : { ok: true as const, raw: null };
    const prevReadOk = readRes.ok;
    const prevRawText = readRes.ok ? readRes.raw : lastRawStorageText;

    const current = ensureBucket(scopeKey);
    const { next, changed } = mutator(current);
    if (!changed) {
      return { ok: true, changed: false, rolledBack: false, message: "変更はありません。" };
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
      prevLastRaw,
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
    lastRawStorageText = persistRes.rawAfter;
    emit();
    return { ok: true, changed: true, rolledBack: false, message: successMessage };
  };

  const getSnapshot = (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
  ): CinemaRackFocusScopeSnapshot => {
    hydrateFromStorage();
    const scopeKey = makeCinemaRackFocusScopeKey(projectId, clipId);
    const cached = snapshotCache.get(scopeKey);
    if (cached) return cached;
    const bucket = buckets.get(scopeKey);
    const effective = bucket ?? defaultBucket();
    const snap: CinemaRackFocusScopeSnapshot = {
      scopeKey,
      hasSavedScope: Boolean(bucket && !bucket.quarantined && !bucket.corrupted),
      settings: effective.settings,
      canUndo: effective.past.length > 0,
      canRedo: effective.future.length > 0,
      historyDepth: effective.past.length,
      futureDepth: effective.future.length,
      corrupted: effective.corrupted,
      quarantined: effective.quarantined,
      globalCorrupted,
      errorMessage: globalCorrupted ? globalCorruptMessage : effective.errorMessage,
    };
    snapshotCache.set(scopeKey, snap);
    return snap;
  };

  const updateSettings = (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    nextSettings: CinemaRackFocusSettings,
    message = "設定を更新しました。",
  ): CinemaRackFocusMutationResult => {
    const validated = validateCinemaRackFocusSettingsObject(nextSettings);
    if (!validated.ok) {
      return { ok: false, changed: false, rolledBack: false, message: validated.message };
    }
    return commitNormalMutation(
      projectId,
      clipId,
      (bucket) => {
        if (areCinemaRackFocusSettingsEqual(bucket.settings, validated.settings)) {
          return { next: bucket, changed: false };
        }
        const nextPast = [...bucket.past, cloneCinemaRackFocusSettings(bucket.settings)].slice(
          -MAX_CINEMA_RACK_FOCUS_HISTORY,
        );
        return {
          changed: true,
          next: {
            settings: cloneCinemaRackFocusSettings(validated.settings),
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
  };

  const undo = (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
  ): CinemaRackFocusMutationResult =>
    commitNormalMutation(
      projectId,
      clipId,
      (bucket) => {
        if (bucket.past.length === 0) return { next: bucket, changed: false };
        const previous = bucket.past[bucket.past.length - 1];
        return {
          changed: true,
          next: {
            ...bucket,
            settings: cloneCinemaRackFocusSettings(previous),
            past: bucket.past.slice(0, -1),
            future: [cloneCinemaRackFocusSettings(bucket.settings), ...bucket.future].slice(
              0,
              MAX_CINEMA_RACK_FOCUS_HISTORY,
            ),
          },
        };
      },
      "変更を元に戻しました。",
    );

  const redo = (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
  ): CinemaRackFocusMutationResult =>
    commitNormalMutation(
      projectId,
      clipId,
      (bucket) => {
        if (bucket.future.length === 0) return { next: bucket, changed: false };
        const restored = bucket.future[0];
        return {
          changed: true,
          next: {
            ...bucket,
            settings: cloneCinemaRackFocusSettings(restored),
            past: [...bucket.past, cloneCinemaRackFocusSettings(bucket.settings)].slice(
              -MAX_CINEMA_RACK_FOCUS_HISTORY,
            ),
            future: bucket.future.slice(1),
          },
        };
      },
      "変更をやり直しました。",
    );

  const resetScope = (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
  ): CinemaRackFocusMutationResult =>
    updateSettings(
      projectId,
      clipId,
      createDefaultCinemaRackFocusSettings(),
      "設定を既定値へ戻しました。",
    );

  const clearScopeQuarantine = (
    projectId: string | null | undefined,
    clipId: string | null | undefined,
  ): CinemaRackFocusMutationResult => {
    hydrateFromStorage();
    if (globalCorrupted) {
      return {
        ok: false,
        changed: false,
        rolledBack: false,
        message: "保存データが全体破損中のため、全体破損の解除を実行してください。",
      };
    }
    const scopeKey = makeCinemaRackFocusScopeKey(projectId, clipId);
    const current = buckets.get(scopeKey);
    if (!current || (!current.quarantined && !current.corrupted)) {
      return { ok: true, changed: false, rolledBack: false, message: "隔離状態ではありません。" };
    }

    const storage = getStorage();
    const prevBuckets = cloneBucketMap(buckets);
    const prevGlobalCorrupted = globalCorrupted;
    const prevGlobalMessage = globalCorruptMessage;
    const prevLastRaw = lastRawStorageText;
    const readRes = storage ? readStorageRaw(storage) : { ok: true as const, raw: null };
    const prevReadOk = readRes.ok;
    const prevRawText = readRes.ok ? readRes.raw : lastRawStorageText;

    buckets.set(scopeKey, defaultBucket());
    const persistRes = persistWithRollback(
      storage,
      buckets,
      prevBuckets,
      prevReadOk,
      prevRawText,
      prevGlobalCorrupted,
      prevGlobalMessage,
      prevLastRaw,
    );
    if (!persistRes.ok) {
      emit();
      return {
        ok: false,
        changed: false,
        rolledBack: persistRes.rolledBack,
        message: "隔離解除の保存に失敗したため直前の状態へ巻き戻しました。",
      };
    }
    lastRawStorageText = persistRes.rawAfter;
    emit();
    return {
      ok: true,
      changed: true,
      rolledBack: false,
      message: "このクリップの隔離を解除し、既定値で再初期化しました。",
    };
  };

  const clearGlobalCorruption = (): CinemaRackFocusMutationResult => {
    hydrateFromStorage();
    if (!globalCorrupted) {
      return {
        ok: true,
        changed: false,
        rolledBack: false,
        message: "全体破損状態ではありません。",
      };
    }

    const storage = getStorage();
    const prevBuckets = cloneBucketMap(buckets);
    const prevGlobalCorrupted = globalCorrupted;
    const prevGlobalMessage = globalCorruptMessage;
    const prevLastRaw = lastRawStorageText;
    const readRes = storage ? readStorageRaw(storage) : { ok: true as const, raw: null };
    const prevReadOk = readRes.ok;
    const prevRawText = readRes.ok ? readRes.raw : lastRawStorageText;

    buckets = new Map();
    globalCorrupted = false;
    globalCorruptMessage = null;

    const persistRes = persistWithRollback(
      storage,
      buckets,
      prevBuckets,
      prevReadOk,
      prevRawText,
      prevGlobalCorrupted,
      prevGlobalMessage,
      prevLastRaw,
      { allowClearGlobal: true },
    );
    if (!persistRes.ok) {
      emit();
      return {
        ok: false,
        changed: false,
        rolledBack: persistRes.rolledBack,
        message: "破損状態の解除保存に失敗したため直前の保護状態へ巻き戻しました。",
      };
    }
    lastRawStorageText = persistRes.rawAfter;
    emit();
    return {
      ok: true,
      changed: true,
      rolledBack: false,
      message: "保存領域の破損状態を解除し、既定値で再初期化しました。",
    };
  };

  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const resetStoreForTests = (): void => {
    hydrated = false;
    globalCorrupted = false;
    globalCorruptMessage = null;
    lastRawStorageText = null;
    buckets = new Map();
    snapshotCache = new Map();
  };

  const isPollutedScopePart = (part: string): boolean => FORBIDDEN_JSON_KEYS.has(part);

  return {
    getSnapshot,
    subscribe,
    updateSettings,
    undo,
    redo,
    resetScope,
    clearScopeQuarantine,
    clearGlobalCorruption,
    hydrateFromStorage,
    resetStoreForTests,
    isPollutedScopePart,
  };
}

export const cinemaRackFocusStore = createCinemaRackFocusStore();
