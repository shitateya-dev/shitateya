/**
 * シネマカメラ光学・AOV 合成検証スタジオの作品別永続化ストア。
 * - `projectId` 可逆タグ付き分離 `localStorage` キー（通常キー / 隔離キー完全分離）
 * - `useSyncExternalStore` 参照安定購読
 * - 50 段 Undo/Redo（51 回目で最古破棄、同値変更は履歴非積載、新規編集時 Redo クリア）
 * - `hydrateFromStorage` で通常キー＋隔離キーを非破壊復元、SSR ガード（`!storage` 安全）
 * - 合算 4 MiB・100,000 ノード書込前検査（当該 `projectId` の通常＋隔離キー合算）
 * - 全書込経路＋`clearTopLevelCorruption()` の完全両キー 3 点ロールバック
 *   （サイレントリードバック不一致・`prevRawCache`・`lastError = prevLastError` 無条件復元）
 * - 未ハイドレート＆`prevRead` 失敗時早期拒否
 * - `Map` + `Object.create(null)` + `Object.hasOwn` で汚染キー 6 種安全
 */

import { useSyncExternalStore } from "react";
import {
  areCinemaCameraOpticsStatesEqual,
  type CinemaCameraOpticsState,
  cloneCinemaCameraOpticsState,
  createDefaultCinemaCameraOpticsState,
  measureUtf8Bytes,
  STORAGE_JSON_LIMITS,
  validateCinemaCameraOpticsStateObject,
  validateStrictJsonText,
} from "./cinemaCameraOpticsAovEngine";

export const OPTICS_STORAGE_PREFIX = "shitateya.cinemaCameraOpticsAov.v1";
export const MAX_OPTICS_HISTORY_STEPS = 50;

const DEFAULT_QUARANTINE_REASON =
  "保存データが破損しているため、安全のためこの作品を隔離しました。";

export interface CinemaOpticsProjectSnapshot {
  readonly state: CinemaCameraOpticsState;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly isQuarantined: boolean;
  readonly isTopLevelCorrupted: boolean;
  readonly quarantineReason: string | null;
  readonly lastError: string | null;
  readonly hydrated: boolean;
}

export interface CinemaOpticsStoreResult {
  readonly ok: boolean;
  readonly error?: string;
}

interface QuarantinedRecord {
  readonly __quarantined: true;
  readonly reason: string;
  readonly rawPayload: string | null;
}

interface ProjectBucket {
  state: CinemaCameraOpticsState;
  undoStack: CinemaCameraOpticsState[];
  redoStack: CinemaCameraOpticsState[];
  isQuarantined: boolean;
  quarantineRecord: QuarantinedRecord | null;
  isTopLevelCorrupted: boolean;
  rawCache: string | null;
  quarantineRawCache: string | null;
  lastError: string | null;
  hydrated: boolean;
  hydratedStorage: Storage | null | undefined;
  snapshot: CinemaOpticsProjectSnapshot;
}

/**
 * `projectId` を衝突不能な可逆タグへエンコードする。
 * `null` / `undefined` / `""` / `"null"` / `"a:b"` / `"a_b"` が絶対に衝突しない。
 */
export function encodeOpticsProjectTag(projectId: string | null | undefined): string {
  if (projectId === null) return "N";
  if (projectId === undefined) return "U";
  if (projectId.length === 0) return "E";
  const escaped = Array.from(projectId)
    .map((ch) => {
      const code = ch.codePointAt(0) ?? 0;
      if (
        (code >= 0x30 && code <= 0x39) ||
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a) ||
        code === 0x2d
      ) {
        return ch;
      }
      return `_${code.toString(16)}_`;
    })
    .join("");
  return `S_${escaped}`;
}

export function getOpticsDataKey(projectId: string | null | undefined): string {
  return `${OPTICS_STORAGE_PREFIX}.data.${encodeOpticsProjectTag(projectId)}`;
}

export function getOpticsQuarantineKey(projectId: string | null | undefined): string {
  return `${OPTICS_STORAGE_PREFIX}.quarantine.${encodeOpticsProjectTag(projectId)}`;
}

function getDefaultStorage(): Storage | null {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== "undefined" && "localStorage" in globalThis) {
      return globalThis.localStorage ?? null;
    }
  } catch {
    return null;
  }
  return null;
}

function countJsonNodesIterative(root: unknown): number {
  let nodes = 0;
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    nodes += 1;
    if (nodes > STORAGE_JSON_LIMITS.maxNodes) return nodes;
    if (cur && typeof cur === "object") {
      if (Array.isArray(cur)) {
        for (let i = 0; i < cur.length; i += 1) stack.push(cur[i]);
      } else {
        const rec = cur as Record<string, unknown>;
        for (const k of Object.keys(rec)) {
          if (Object.hasOwn(rec, k)) stack.push(rec[k]);
        }
      }
    }
  }
  return nodes;
}

function makeSnapshot(bucket: ProjectBucket): CinemaOpticsProjectSnapshot {
  return {
    state: cloneCinemaCameraOpticsState(bucket.state),
    undoCount: bucket.undoStack.length,
    redoCount: bucket.redoStack.length,
    isQuarantined: bucket.isQuarantined,
    isTopLevelCorrupted: bucket.isTopLevelCorrupted,
    quarantineReason: bucket.quarantineRecord?.reason ?? null,
    lastError: bucket.lastError,
    hydrated: bucket.hydrated,
  };
}

function createEmptyBucket(): ProjectBucket {
  const state = createDefaultCinemaCameraOpticsState();
  const bucket: ProjectBucket = {
    state,
    undoStack: [],
    redoStack: [],
    isQuarantined: false,
    quarantineRecord: null,
    isTopLevelCorrupted: false,
    rawCache: null,
    quarantineRawCache: null,
    lastError: null,
    hydrated: false,
    hydratedStorage: undefined,
    snapshot: {
      state: cloneCinemaCameraOpticsState(state),
      undoCount: 0,
      redoCount: 0,
      isQuarantined: false,
      isTopLevelCorrupted: false,
      quarantineReason: null,
      lastError: null,
      hydrated: false,
    },
  };
  return bucket;
}

function readKeySafe(
  storage: Storage,
  key: string,
): { readonly ok: true; readonly value: string | null } | { readonly ok: false } {
  try {
    return { ok: true, value: storage.getItem(key) };
  } catch {
    return { ok: false };
  }
}

function restoreSingleKeySafe(storage: Storage, key: string, prevValue: string | null): void {
  try {
    if (prevValue === null) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, prevValue);
    }
  } catch {
    // ロールバック時の二次例外は握りつぶし、メモリ復元とエラー返却を優先する
  }
}

function checkCombinedPayloadBudget(
  dataText: string | null,
  quarantineText: string | null,
): string | null {
  const dataBytes = dataText !== null ? measureUtf8Bytes(dataText) : 0;
  const qBytes = quarantineText !== null ? measureUtf8Bytes(quarantineText) : 0;
  if (dataBytes + qBytes > STORAGE_JSON_LIMITS.maxBytes) {
    return `保存データ合算サイズ（${dataBytes + qBytes} bytes）が上限（${STORAGE_JSON_LIMITS.maxBytes} bytes）を超過しています。`;
  }
  let totalNodes = 0;
  if (dataText !== null) {
    const parsed = validateStrictJsonText(dataText, STORAGE_JSON_LIMITS);
    if (!parsed.ok) return parsed.error;
    totalNodes += countJsonNodesIterative(parsed.value);
  }
  if (quarantineText !== null) {
    const parsed = validateStrictJsonText(quarantineText, STORAGE_JSON_LIMITS);
    if (!parsed.ok) return parsed.error;
    totalNodes += countJsonNodesIterative(parsed.value);
  }
  if (totalNodes > STORAGE_JSON_LIMITS.maxNodes) {
    return `保存データ合算ノード数（${totalNodes}）が上限（${STORAGE_JSON_LIMITS.maxNodes}）を超過しています。`;
  }
  return null;
}

export function createCinemaCameraOpticsAovStore(defaultStorageOverride?: Storage | null) {
  const buckets = new Map<string, ProjectBucket>();
  const listeners = new Set<() => void>();

  function notify(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  function resolveStorage(override?: Storage | null): Storage | null {
    if (override !== undefined) return override;
    if (defaultStorageOverride !== undefined) return defaultStorageOverride;
    return getDefaultStorage();
  }

  function getOrCreateBucket(tag: string): ProjectBucket {
    let bucket = buckets.get(tag);
    if (!bucket) {
      bucket = createEmptyBucket();
      buckets.set(tag, bucket);
    }
    return bucket;
  }

  function hydrateFromStorage(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): ProjectBucket {
    const tag = encodeOpticsProjectTag(projectId);
    const bucket = getOrCreateBucket(tag);
    const storage = resolveStorage(storageOverride);

    if (bucket.hydrated && bucket.hydratedStorage === storage) {
      return bucket;
    }

    bucket.hydratedStorage = storage;
    bucket.undoStack = [];
    bucket.redoStack = [];
    bucket.isQuarantined = false;
    bucket.quarantineRecord = null;
    bucket.isTopLevelCorrupted = false;
    bucket.rawCache = null;
    bucket.quarantineRawCache = null;
    bucket.lastError = null;
    bucket.state = createDefaultCinemaCameraOpticsState();

    // SSR 安全: ストレージ非存在時は例外なし・書込なしで hydrated = true
    if (!storage) {
      bucket.hydrated = true;
      bucket.snapshot = makeSnapshot(bucket);
      return bucket;
    }

    const dataKey = getOpticsDataKey(projectId);
    const qKey = getOpticsQuarantineKey(projectId);
    const dataRead = readKeySafe(storage, dataKey);
    const qRead = readKeySafe(storage, qKey);

    if (!dataRead.ok || !qRead.ok) {
      bucket.isTopLevelCorrupted = true;
      bucket.quarantineRecord = {
        __quarantined: true,
        reason: "ストレージの読み取りに失敗しました。",
        rawPayload: null,
      };
      bucket.lastError = "ストレージの読み取りに失敗しました。";
      bucket.hydrated = true;
      bucket.snapshot = makeSnapshot(bucket);
      return bucket;
    }

    bucket.rawCache = dataRead.value;
    bucket.quarantineRawCache = qRead.value;

    // 1. 隔離キーを非破壊復元
    if (qRead.value !== null) {
      const checkedQ = validateStrictJsonText(qRead.value, STORAGE_JSON_LIMITS);
      if (checkedQ.ok && checkedQ.value.__quarantined === true) {
        const reason =
          typeof checkedQ.value.reason === "string" && checkedQ.value.reason.trim().length > 0
            ? checkedQ.value.reason.trim()
            : DEFAULT_QUARANTINE_REASON;
        const rawPayload =
          typeof checkedQ.value.rawPayload === "string" ? checkedQ.value.rawPayload : null;
        bucket.isQuarantined = true;
        bucket.quarantineRecord = { __quarantined: true, reason, rawPayload };
      } else {
        // 隔離キー自体が破損している場合も非破壊で隔離扱いにする
        bucket.isQuarantined = true;
        bucket.quarantineRecord = {
          __quarantined: true,
          reason: DEFAULT_QUARANTINE_REASON,
          rawPayload: qRead.value,
        };
      }
      bucket.lastError = bucket.quarantineRecord.reason;
    }

    // 2. 通常キーの読取・厳格検証（合算サイズ・ノード検査含む）
    if (dataRead.value !== null) {
      const dataBytes = measureUtf8Bytes(dataRead.value);
      const qBytes = qRead.value !== null ? measureUtf8Bytes(qRead.value) : 0;
      if (dataBytes + qBytes > STORAGE_JSON_LIMITS.maxBytes) {
        bucket.isTopLevelCorrupted = true;
        const reason = "保存データ合算サイズが上限を超過しているため隔離しました。";
        bucket.quarantineRecord = bucket.quarantineRecord ?? {
          __quarantined: true,
          reason,
          rawPayload: null,
        };
        bucket.lastError = reason;
      } else {
        const checkedData = validateStrictJsonText(dataRead.value, STORAGE_JSON_LIMITS);
        if (!checkedData.ok) {
          bucket.isTopLevelCorrupted = true;
          const reason = `保存データが破損しています: ${checkedData.error}`;
          bucket.quarantineRecord = bucket.quarantineRecord ?? {
            __quarantined: true,
            reason,
            rawPayload: dataRead.value,
          };
          bucket.lastError = reason;
        } else {
          const envelope = checkedData.value;
          const allowedEnvKeys = new Set(["version", "state"]);
          let envOk =
            Object.hasOwn(envelope, "version") &&
            envelope.version === 1 &&
            Object.hasOwn(envelope, "state");
          if (envOk) {
            for (const k of Object.keys(envelope)) {
              if (!allowedEnvKeys.has(k)) {
                envOk = false;
                break;
              }
            }
          }
          if (!envOk) {
            bucket.isTopLevelCorrupted = true;
            const reason = "保存データのエンベロープ構造が不正です。";
            bucket.quarantineRecord = bucket.quarantineRecord ?? {
              __quarantined: true,
              reason,
              rawPayload: dataRead.value,
            };
            bucket.lastError = reason;
          } else {
            const stateCheck = validateCinemaCameraOpticsStateObject(envelope.state);
            if (!stateCheck.ok) {
              bucket.isQuarantined = true;
              const reason = `保存状態が不正です: ${stateCheck.error}`;
              bucket.quarantineRecord = bucket.quarantineRecord ?? {
                __quarantined: true,
                reason,
                rawPayload: dataRead.value,
              };
              bucket.lastError = reason;
            } else {
              bucket.state = stateCheck.state;
            }
          }
        }
      }
    }

    bucket.hydrated = true;
    bucket.snapshot = makeSnapshot(bucket);
    return bucket;
  }

  function getSnapshot(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): CinemaOpticsProjectSnapshot {
    const bucket = hydrateFromStorage(projectId, storageOverride);
    return bucket.snapshot;
  }

  function persistBothKeysWithRollback(
    bucket: ProjectBucket,
    storage: Storage | null,
    dataKey: string,
    qKey: string,
    nextDataRaw: string | null,
    nextQuarantineRaw: string | null,
    saved: {
      readonly state: CinemaCameraOpticsState;
      readonly undoStack: CinemaCameraOpticsState[];
      readonly redoStack: CinemaCameraOpticsState[];
      readonly isQuarantined: boolean;
      readonly quarantineRecord: QuarantinedRecord | null;
      readonly isTopLevelCorrupted: boolean;
      readonly rawCache: string | null;
      readonly quarantineRawCache: string | null;
      readonly lastError: string | null;
    },
    prevDataReadOk: boolean,
    prevDataRaw: string | null,
    prevQReadOk: boolean,
    prevQRaw: string | null,
  ): CinemaOpticsStoreResult {
    const restoreMemory = (err: string | null) => {
      bucket.state = saved.state;
      bucket.undoStack = saved.undoStack;
      bucket.redoStack = saved.redoStack;
      bucket.isQuarantined = saved.isQuarantined;
      bucket.quarantineRecord = saved.quarantineRecord;
      bucket.isTopLevelCorrupted = saved.isTopLevelCorrupted;
      bucket.rawCache = saved.rawCache;
      bucket.quarantineRawCache = saved.quarantineRawCache;
      // 要件: lastError を prevLastError へ無条件復元する
      bucket.lastError = err;
      bucket.snapshot = makeSnapshot(bucket);
    };

    if (!storage) {
      bucket.rawCache = nextDataRaw;
      bucket.quarantineRawCache = nextQuarantineRaw;
      bucket.snapshot = makeSnapshot(bucket);
      notify();
      return { ok: true };
    }

    if (!prevDataReadOk || !prevQReadOk) {
      const error = "事前ストレージ読み取りに失敗したため変更を中止しました。";
      restoreMemory(saved.lastError);
      notify();
      return { ok: false, error };
    }

    // 書込前合算 4 MiB / 100,000 ノード検査
    const budgetErr = checkCombinedPayloadBudget(nextDataRaw, nextQuarantineRaw);
    if (budgetErr) {
      restoreMemory(saved.lastError);
      notify();
      return { ok: false, error: budgetErr };
    }

    const rollbackStorage = () => {
      restoreSingleKeySafe(storage, dataKey, prevDataRaw);
      restoreSingleKeySafe(storage, qKey, prevQRaw);
    };

    try {
      if (nextDataRaw === null) {
        storage.removeItem(dataKey);
      } else {
        storage.setItem(dataKey, nextDataRaw);
      }
      if (nextQuarantineRaw === null) {
        storage.removeItem(qKey);
      } else {
        storage.setItem(qKey, nextQuarantineRaw);
      }

      // サイレントリードバック検証（両キー）
      const readBackData = storage.getItem(dataKey);
      const readBackQ = storage.getItem(qKey);
      if (readBackData !== nextDataRaw || readBackQ !== nextQuarantineRaw) {
        rollbackStorage();
        restoreMemory(saved.lastError);
        notify();
        return {
          ok: false,
          error: "保存結果の読み戻し検証に失敗したため直前の状態へ戻しました。",
        };
      }
    } catch {
      rollbackStorage();
      restoreMemory(saved.lastError);
      notify();
      return {
        ok: false,
        error: "ストレージ書き込みに失敗したため直前の状態へ戻しました。",
      };
    }

    bucket.rawCache = nextDataRaw;
    bucket.quarantineRawCache = nextQuarantineRaw;
    bucket.snapshot = makeSnapshot(bucket);
    notify();
    return { ok: true };
  }

  function captureSaved(bucket: ProjectBucket) {
    return {
      state: cloneCinemaCameraOpticsState(bucket.state),
      undoStack: bucket.undoStack.map(cloneCinemaCameraOpticsState),
      redoStack: bucket.redoStack.map(cloneCinemaCameraOpticsState),
      isQuarantined: bucket.isQuarantined,
      quarantineRecord: bucket.quarantineRecord ? { ...bucket.quarantineRecord } : null,
      isTopLevelCorrupted: bucket.isTopLevelCorrupted,
      rawCache: bucket.rawCache,
      quarantineRawCache: bucket.quarantineRawCache,
      lastError: bucket.lastError,
    };
  }

  function requireHydratedAndReadBoth(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ):
    | {
        readonly ok: true;
        readonly bucket: ProjectBucket;
        readonly storage: Storage | null;
        readonly dataKey: string;
        readonly qKey: string;
        readonly prevDataRaw: string | null;
        readonly prevQRaw: string | null;
      }
    | { readonly ok: false; readonly error: string } {
    const tag = encodeOpticsProjectTag(projectId);
    const bucket = buckets.get(tag);
    if (!bucket?.hydrated) {
      return {
        ok: false,
        error: "ストアのハイドレート完了前には変更を実行できません。",
      };
    }
    const storage = resolveStorage(storageOverride);
    const dataKey = getOpticsDataKey(projectId);
    const qKey = getOpticsQuarantineKey(projectId);
    if (!storage) {
      return { ok: true, bucket, storage: null, dataKey, qKey, prevDataRaw: null, prevQRaw: null };
    }
    const dRead = readKeySafe(storage, dataKey);
    const qRead = readKeySafe(storage, qKey);
    if (!dRead.ok || !qRead.ok) {
      return {
        ok: false,
        error: "事前ストレージ読み取りに失敗したため変更を中止しました。",
      };
    }
    return {
      ok: true,
      bucket,
      storage,
      dataKey,
      qKey,
      prevDataRaw: dRead.value,
      prevQRaw: qRead.value,
    };
  }

  function commitMutation(
    projectId: string | null | undefined,
    updater: (prev: CinemaCameraOpticsState) => CinemaCameraOpticsState,
    options?: {
      readonly recordHistory?: boolean;
      readonly storage?: Storage | null;
    },
  ): CinemaOpticsStoreResult {
    const prep = requireHydratedAndReadBoth(projectId, options?.storage);
    if (!prep.ok) return prep;
    const { bucket, storage, dataKey, qKey, prevDataRaw, prevQRaw } = prep;

    if (bucket.isTopLevelCorrupted || bucket.isQuarantined) {
      return {
        ok: false,
        error:
          bucket.quarantineRecord?.reason ??
          "保存データが破損・隔離中のため、明示的に隔離を解除してください。",
      };
    }

    const prevState = cloneCinemaCameraOpticsState(bucket.state);
    const nextState = cloneCinemaCameraOpticsState(updater(prevState));
    if (areCinemaCameraOpticsStatesEqual(prevState, nextState)) {
      return { ok: true };
    }

    const saved = captureSaved(bucket);
    const recordHistory = options?.recordHistory !== false;
    if (recordHistory) {
      bucket.undoStack = [...bucket.undoStack, prevState].slice(-MAX_OPTICS_HISTORY_STEPS);
      bucket.redoStack = [];
    }
    bucket.state = nextState;
    bucket.lastError = null;

    const nextDataRaw = JSON.stringify({ version: 1, state: nextState });
    return persistBothKeysWithRollback(
      bucket,
      storage,
      dataKey,
      qKey,
      nextDataRaw,
      prevQRaw,
      saved,
      true,
      prevDataRaw,
      true,
      prevQRaw,
    );
  }

  function undo(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): CinemaOpticsStoreResult {
    const prep = requireHydratedAndReadBoth(projectId, storageOverride);
    if (!prep.ok) return prep;
    const { bucket, storage, dataKey, qKey, prevDataRaw, prevQRaw } = prep;
    if (bucket.isTopLevelCorrupted || bucket.isQuarantined) {
      return {
        ok: false,
        error:
          bucket.quarantineRecord?.reason ??
          "保存データが破損・隔離中のため、Undo は実行できません。",
      };
    }
    if (bucket.undoStack.length === 0) return { ok: true };

    const saved = captureSaved(bucket);
    const prev = bucket.undoStack[bucket.undoStack.length - 1];
    const current = cloneCinemaCameraOpticsState(bucket.state);
    bucket.undoStack = bucket.undoStack.slice(0, -1);
    bucket.redoStack = [...bucket.redoStack, current].slice(-MAX_OPTICS_HISTORY_STEPS);
    bucket.state = cloneCinemaCameraOpticsState(prev);
    bucket.lastError = null;

    const nextDataRaw = JSON.stringify({ version: 1, state: bucket.state });
    return persistBothKeysWithRollback(
      bucket,
      storage,
      dataKey,
      qKey,
      nextDataRaw,
      prevQRaw,
      saved,
      true,
      prevDataRaw,
      true,
      prevQRaw,
    );
  }

  function redo(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): CinemaOpticsStoreResult {
    const prep = requireHydratedAndReadBoth(projectId, storageOverride);
    if (!prep.ok) return prep;
    const { bucket, storage, dataKey, qKey, prevDataRaw, prevQRaw } = prep;
    if (bucket.isTopLevelCorrupted || bucket.isQuarantined) {
      return {
        ok: false,
        error:
          bucket.quarantineRecord?.reason ??
          "保存データが破損・隔離中のため、Redo は実行できません。",
      };
    }
    if (bucket.redoStack.length === 0) return { ok: true };

    const saved = captureSaved(bucket);
    const next = bucket.redoStack[bucket.redoStack.length - 1];
    const current = cloneCinemaCameraOpticsState(bucket.state);
    bucket.redoStack = bucket.redoStack.slice(0, -1);
    bucket.undoStack = [...bucket.undoStack, current].slice(-MAX_OPTICS_HISTORY_STEPS);
    bucket.state = cloneCinemaCameraOpticsState(next);
    bucket.lastError = null;

    const nextDataRaw = JSON.stringify({ version: 1, state: bucket.state });
    return persistBothKeysWithRollback(
      bucket,
      storage,
      dataKey,
      qKey,
      nextDataRaw,
      prevQRaw,
      saved,
      true,
      prevDataRaw,
      true,
      prevQRaw,
    );
  }

  function clearProjectQuarantine(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): CinemaOpticsStoreResult {
    const prep = requireHydratedAndReadBoth(projectId, storageOverride);
    if (!prep.ok) return prep;
    const { bucket, storage, dataKey, qKey, prevDataRaw, prevQRaw } = prep;

    const saved = captureSaved(bucket);
    const fresh = createDefaultCinemaCameraOpticsState();
    bucket.state = fresh;
    bucket.undoStack = [];
    bucket.redoStack = [];
    bucket.isQuarantined = false;
    bucket.quarantineRecord = null;
    bucket.isTopLevelCorrupted = false;
    bucket.lastError = null;

    const nextDataRaw = JSON.stringify({ version: 1, state: fresh });
    return persistBothKeysWithRollback(
      bucket,
      storage,
      dataKey,
      qKey,
      nextDataRaw,
      null,
      saved,
      true,
      prevDataRaw,
      true,
      prevQRaw,
    );
  }

  function clearTopLevelCorruption(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): CinemaOpticsStoreResult {
    return clearProjectQuarantine(projectId, storageOverride);
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    hydrateFromStorage,
    getSnapshot,
    commitMutation,
    undo,
    redo,
    clearProjectQuarantine,
    clearTopLevelCorruption,
    subscribe,
  };
}

export const defaultCinemaCameraOpticsStore = createCinemaCameraOpticsAovStore();

export function useCinemaCameraOpticsSnapshot(
  projectId: string | null | undefined,
  storage?: Storage | null,
  store = defaultCinemaCameraOpticsStore,
): CinemaOpticsProjectSnapshot {
  return useSyncExternalStore(
    store.subscribe,
    () => store.getSnapshot(projectId, storage),
    () => store.getSnapshot(projectId, storage),
  );
}
