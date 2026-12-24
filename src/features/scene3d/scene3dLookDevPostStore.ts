/**
 * 3D 環境照明・SSAO・HDR ブルーム／トーン仕上げスタジオの作品別永続化ストア。
 * - `projectId` 名前空間分離（`Map` 管理で `toString` / `__proto__` 衝突なし）
 * - `useSyncExternalStore` 参照安定購読
 * - 50 段 Undo/Redo（51 回目で最古破棄、同値変更は履歴非積載）
 * - 未ハイドレート保護（commitMutation/undo/redo/releaseQuarantine 先頭で hydrate 完了後に退避）
 * - 合算ストレージ復元上限分離（4 MiB / 100,000 nodes / 深さ 16）＋作品単位隔離
 *   （無汚染 `__quarantined` マーカー保持・隔離中通常書込ブロック・明示解除対応）
 * - `prevReadOk` 分離・破損生データ優先保持の 3 点ロールバック
 */

import { useSyncExternalStore } from "react";
import {
  areLookDevPostStatesEqual,
  cloneLookDevPostState,
  createDefaultLookDevPostState,
  type Scene3DLookDevPostState,
  STORAGE_JSON_LIMITS,
  validateLookDevPostStateObject,
  validateStrictJsonText,
} from "./scene3dLookDevPostEngine";

export const LOOKDEV_POST_STORAGE_KEY = "shitateya.scene3dLookDevPost.v1";
export const MAX_LOOKDEV_HISTORY_STEPS = 50;
const DEFAULT_PROJECT_KEY = "__default__";
const DEFAULT_QUARANTINE_REASON =
  "保存データが破損しているため、安全のためこの作品を隔離しました。";

export interface LookDevPostProjectSnapshot {
  readonly state: Scene3DLookDevPostState;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly loadCorrupted: boolean;
  readonly quarantineReason: string | null;
}

export interface LookDevPostStoreResult {
  readonly ok: boolean;
  readonly error?: string;
}

interface QuarantinedMarker {
  readonly __quarantined: true;
  readonly reason: string;
  readonly rawPayload: string | null;
}

interface InternalProjectBucket {
  state: Scene3DLookDevPostState;
  undoStack: Scene3DLookDevPostState[];
  redoStack: Scene3DLookDevPostState[];
  loadCorrupted: boolean;
  quarantineReason: string | null;
  snapshot: LookDevPostProjectSnapshot;
}

export function resolveLookDevProjectKey(projectId: string | null | undefined): string {
  const trimmed = typeof projectId === "string" ? projectId.trim() : "";
  return trimmed.length > 0 ? trimmed : DEFAULT_PROJECT_KEY;
}

const resolveProjectKey = resolveLookDevProjectKey;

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

function makeSnapshot(bucket: InternalProjectBucket): LookDevPostProjectSnapshot {
  return {
    state: cloneLookDevPostState(bucket.state),
    undoCount: bucket.undoStack.length,
    redoCount: bucket.redoStack.length,
    loadCorrupted: bucket.loadCorrupted,
    quarantineReason: bucket.quarantineReason,
  };
}

function makeBucket(
  state: Scene3DLookDevPostState,
  undoStack: Scene3DLookDevPostState[] = [],
  redoStack: Scene3DLookDevPostState[] = [],
  loadCorrupted = false,
  quarantineReason: string | null = null,
): InternalProjectBucket {
  const bucket: InternalProjectBucket = {
    state: cloneLookDevPostState(state),
    undoStack: undoStack.map(cloneLookDevPostState),
    redoStack: redoStack.map(cloneLookDevPostState),
    loadCorrupted,
    quarantineReason,
    snapshot: {
      state: cloneLookDevPostState(state),
      undoCount: undoStack.length,
      redoCount: redoStack.length,
      loadCorrupted,
      quarantineReason,
    },
  };
  return bucket;
}

function makeQuarantineReason(raw: unknown): string {
  if (typeof raw === "string" && raw.trim().length > 0) return raw.trim();
  return DEFAULT_QUARANTINE_REASON;
}

function serializeEnvelope(
  buckets: Map<string, InternalProjectBucket>,
  quarantined: Map<string, QuarantinedMarker>,
): string {
  const projects: Record<string, Scene3DLookDevPostState | QuarantinedMarker> = Object.create(null);
  for (const [key, bucket] of buckets.entries()) {
    const marker = quarantined.get(key);
    if (marker) {
      projects[key] = marker;
    } else {
      projects[key] = cloneLookDevPostState(bucket.state);
    }
  }
  for (const [key, marker] of quarantined.entries()) {
    if (!Object.hasOwn(projects, key)) {
      projects[key] = marker;
    }
  }
  return JSON.stringify({ version: 1, projects });
}

export function createLookDevPostStore(defaultStorageOverride?: Storage | null) {
  let hydrated = false;
  let hydratedStorage: Storage | null | undefined;
  let rootCorrupted = false;
  let rootCorruptedReason: string | null = null;
  let rawCorruptedSnapshot: string | null = null;
  let buckets = new Map<string, InternalProjectBucket>();
  let quarantined = new Map<string, QuarantinedMarker>();
  const defaultSnapshots = new Map<string, LookDevPostProjectSnapshot>();
  const listeners = new Set<() => void>();

  function notifyListeners(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  function resolveStorage(storageOverride?: Storage | null): Storage | null {
    if (storageOverride !== undefined) return storageOverride;
    if (defaultStorageOverride !== undefined) return defaultStorageOverride;
    return getDefaultStorage();
  }

  function hydrateFromStorage(storageOverride?: Storage | null): void {
    const storage = resolveStorage(storageOverride);
    if (hydrated && hydratedStorage === storage) return;

    const nextBuckets = new Map<string, InternalProjectBucket>();
    const nextQuarantined = new Map<string, QuarantinedMarker>();
    let nextRootCorrupted = false;
    let nextRootReason: string | null = null;
    let nextRawCorrupted: string | null = null;

    if (!storage) {
      buckets = nextBuckets;
      quarantined = nextQuarantined;
      rootCorrupted = false;
      rootCorruptedReason = null;
      rawCorruptedSnapshot = null;
      defaultSnapshots.clear();
      hydrated = true;
      hydratedStorage = storage;
      return;
    }

    try {
      const raw = storage.getItem(LOOKDEV_POST_STORAGE_KEY);
      if (raw !== null) {
        const checked = validateStrictJsonText(raw, STORAGE_JSON_LIMITS);
        if (
          checked.ok &&
          checked.value.version === 1 &&
          checked.value.projects &&
          typeof checked.value.projects === "object" &&
          !Array.isArray(checked.value.projects)
        ) {
          const projectsObj = checked.value.projects as Record<string, unknown>;
          for (const key of Object.keys(projectsObj)) {
            if (!Object.hasOwn(projectsObj, key)) continue;
            const entry = projectsObj[key];
            if (entry && typeof entry === "object" && !Array.isArray(entry)) {
              const entryObj = entry as Record<string, unknown>;
              if (entryObj.__quarantined === true) {
                const reason = makeQuarantineReason(entryObj.reason);
                const rawPayload =
                  typeof entryObj.rawPayload === "string" ? entryObj.rawPayload : null;
                nextQuarantined.set(key, { __quarantined: true, reason, rawPayload });
                nextBuckets.set(
                  key,
                  makeBucket(createDefaultLookDevPostState(), [], [], true, reason),
                );
                continue;
              }
              const validated = validateLookDevPostStateObject(entryObj);
              if (validated.ok) {
                nextBuckets.set(key, makeBucket(validated.state));
              } else {
                const reason = validated.error;
                let safePayload: string | null = null;
                try {
                  safePayload = JSON.stringify(entryObj);
                } catch {
                  safePayload = null;
                }
                nextQuarantined.set(key, { __quarantined: true, reason, rawPayload: safePayload });
                nextBuckets.set(
                  key,
                  makeBucket(createDefaultLookDevPostState(), [], [], true, reason),
                );
              }
            } else {
              const reason = DEFAULT_QUARANTINE_REASON;
              nextQuarantined.set(key, { __quarantined: true, reason, rawPayload: null });
              nextBuckets.set(
                key,
                makeBucket(createDefaultLookDevPostState(), [], [], true, reason),
              );
            }
          }
        } else {
          nextRootCorrupted = true;
          nextRootReason = checked.ok
            ? "保存データ構造が未対応のため、全作品の自動上書きを停止しました。"
            : checked.error;
          nextRawCorrupted = raw;
        }
      }
    } catch {
      nextRootCorrupted = true;
      nextRootReason = "ストレージの読み取りに失敗しました。";
      nextRawCorrupted = null;
    }

    buckets = nextBuckets;
    quarantined = nextQuarantined;
    rootCorrupted = nextRootCorrupted;
    rootCorruptedReason = nextRootReason;
    rawCorruptedSnapshot = nextRawCorrupted;
    defaultSnapshots.clear();
    hydrated = true;
    hydratedStorage = storage;
  }

  function getSnapshot(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): LookDevPostProjectSnapshot {
    hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const existing = buckets.get(key);
    if (existing) return existing.snapshot;
    let cached = defaultSnapshots.get(key);
    if (
      !cached ||
      cached.loadCorrupted !== rootCorrupted ||
      cached.quarantineReason !== rootCorruptedReason
    ) {
      cached = {
        state: createDefaultLookDevPostState(),
        undoCount: 0,
        redoCount: 0,
        loadCorrupted: rootCorrupted,
        quarantineReason: rootCorruptedReason,
      };
      defaultSnapshots.set(key, cached);
    }
    return cached;
  }

  function cloneBucketsMap(
    source: Map<string, InternalProjectBucket>,
  ): Map<string, InternalProjectBucket> {
    const out = new Map<string, InternalProjectBucket>();
    for (const [key, b] of source.entries()) {
      out.set(
        key,
        makeBucket(b.state, b.undoStack, b.redoStack, b.loadCorrupted, b.quarantineReason),
      );
    }
    return out;
  }

  function cloneQuarantinedMap(
    source: Map<string, QuarantinedMarker>,
  ): Map<string, QuarantinedMarker> {
    const out = new Map<string, QuarantinedMarker>();
    for (const [key, m] of source.entries()) {
      out.set(key, { ...m });
    }
    return out;
  }

  function readRawSafe(storage: Storage | null): {
    readonly readOk: boolean;
    readonly prevRaw: string | null;
  } {
    if (!storage) return { readOk: true, prevRaw: null };
    try {
      return { readOk: true, prevRaw: storage.getItem(LOOKDEV_POST_STORAGE_KEY) };
    } catch {
      return { readOk: false, prevRaw: null };
    }
  }

  function persistWithThreePointRollback(
    storage: Storage | null,
    prevBuckets: Map<string, InternalProjectBucket>,
    prevQuarantined: Map<string, QuarantinedMarker>,
    prevRootCorrupted: boolean,
    prevRootReason: string | null,
    prevRawCorrupted: string | null,
    prevReadOk: boolean,
    prevRaw: string | null,
  ): LookDevPostStoreResult {
    if (!storage) {
      defaultSnapshots.clear();
      notifyListeners();
      return { ok: true };
    }

    const nextSerialized = serializeEnvelope(buckets, quarantined);
    const restoreAll = () => {
      buckets = prevBuckets;
      quarantined = prevQuarantined;
      rootCorrupted = prevRootCorrupted;
      rootCorruptedReason = prevRootReason;
      rawCorruptedSnapshot = prevRawCorrupted;
      defaultSnapshots.clear();
      // 読み取り自体に失敗していた場合は、未知・破損生データを破壊しないようストレージ上書きを行わない
      if (!prevReadOk) return;
      try {
        if (prevRawCorrupted !== null) {
          storage.setItem(LOOKDEV_POST_STORAGE_KEY, prevRawCorrupted);
        } else if (prevRaw === null) {
          storage.removeItem(LOOKDEV_POST_STORAGE_KEY);
        } else {
          storage.setItem(LOOKDEV_POST_STORAGE_KEY, prevRaw);
        }
      } catch {
        // 二次例外は握りつぶし、メモリ・履歴復元とエラー返却を優先する
      }
    };

    try {
      storage.setItem(LOOKDEV_POST_STORAGE_KEY, nextSerialized);
      const readBack = storage.getItem(LOOKDEV_POST_STORAGE_KEY);
      if (readBack !== nextSerialized) {
        restoreAll();
        notifyListeners();
        return {
          ok: false,
          error: "保存結果の読み戻し検証に失敗したため直前の状態へ戻しました。",
        };
      }
    } catch {
      restoreAll();
      notifyListeners();
      return {
        ok: false,
        error: "ストレージ書き込みに失敗したため直前の状態へ戻しました。",
      };
    }

    defaultSnapshots.clear();
    notifyListeners();
    return { ok: true };
  }

  function commitMutation(
    projectId: string | null | undefined,
    updater: (prev: Scene3DLookDevPostState) => Scene3DLookDevPostState,
    options?: {
      readonly recordHistory?: boolean;
      readonly storage?: Storage | null;
    },
  ): LookDevPostStoreResult {
    // 必ずハイドレート完了後に退避し、他作品データ消失を防止する
    hydrateFromStorage(options?.storage);
    const key = resolveProjectKey(projectId);
    if (rootCorrupted) {
      return {
        ok: false,
        error:
          rootCorruptedReason ??
          "保存データが破損しているため隔離中です。明示的に隔離を解除してください。",
      };
    }
    const existingQ = quarantined.get(key);
    if (existingQ) {
      return {
        ok: false,
        error: `${existingQ.reason}（隔離解除で初期化できます）`,
      };
    }

    const storage = resolveStorage(options?.storage);
    const currentBucket = buckets.get(key);
    const prevState = currentBucket
      ? cloneLookDevPostState(currentBucket.state)
      : createDefaultLookDevPostState();
    const nextState = cloneLookDevPostState(updater(prevState));

    // 直前状態と完全同値なら履歴・Redo・書込を行わない
    if (areLookDevPostStatesEqual(prevState, nextState)) {
      return { ok: true };
    }

    const prevBuckets = cloneBucketsMap(buckets);
    const prevQuarantined = cloneQuarantinedMap(quarantined);
    const { readOk: prevReadOk, prevRaw } = readRawSafe(storage);

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = makeBucket(createDefaultLookDevPostState());
      buckets.set(key, bucket);
    }

    const recordHistory = options?.recordHistory !== false;
    if (recordHistory) {
      bucket.undoStack = [...bucket.undoStack, prevState].slice(-MAX_LOOKDEV_HISTORY_STEPS);
      bucket.redoStack = [];
    }
    bucket.state = nextState;
    bucket.loadCorrupted = false;
    bucket.quarantineReason = null;
    bucket.snapshot = makeSnapshot(bucket);

    return persistWithThreePointRollback(
      storage,
      prevBuckets,
      prevQuarantined,
      rootCorrupted,
      rootCorruptedReason,
      rawCorruptedSnapshot,
      prevReadOk,
      prevRaw,
    );
  }

  function undo(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): LookDevPostStoreResult {
    hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    if (rootCorrupted || quarantined.has(key)) {
      return { ok: false, error: "隔離中の作品は操作できません。先に隔離を解除してください。" };
    }
    const existing = buckets.get(key);
    if (!existing || existing.undoStack.length === 0) {
      return { ok: false, error: "元に戻せる操作がありません。" };
    }

    const storage = resolveStorage(storageOverride);
    const prevBuckets = cloneBucketsMap(buckets);
    const prevQuarantined = cloneQuarantinedMap(quarantined);
    const { readOk: prevReadOk, prevRaw } = readRawSafe(storage);

    const target = existing.undoStack[existing.undoStack.length - 1];
    existing.undoStack = existing.undoStack.slice(0, -1);
    existing.redoStack = [...existing.redoStack, cloneLookDevPostState(existing.state)].slice(
      -MAX_LOOKDEV_HISTORY_STEPS,
    );
    existing.state = cloneLookDevPostState(target);
    existing.snapshot = makeSnapshot(existing);

    return persistWithThreePointRollback(
      storage,
      prevBuckets,
      prevQuarantined,
      rootCorrupted,
      rootCorruptedReason,
      rawCorruptedSnapshot,
      prevReadOk,
      prevRaw,
    );
  }

  function redo(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): LookDevPostStoreResult {
    hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    if (rootCorrupted || quarantined.has(key)) {
      return { ok: false, error: "隔離中の作品は操作できません。先に隔離を解除してください。" };
    }
    const existing = buckets.get(key);
    if (!existing || existing.redoStack.length === 0) {
      return { ok: false, error: "やり直せる操作がありません。" };
    }

    const storage = resolveStorage(storageOverride);
    const prevBuckets = cloneBucketsMap(buckets);
    const prevQuarantined = cloneQuarantinedMap(quarantined);
    const { readOk: prevReadOk, prevRaw } = readRawSafe(storage);

    const target = existing.redoStack[existing.redoStack.length - 1];
    existing.redoStack = existing.redoStack.slice(0, -1);
    existing.undoStack = [...existing.undoStack, cloneLookDevPostState(existing.state)].slice(
      -MAX_LOOKDEV_HISTORY_STEPS,
    );
    existing.state = cloneLookDevPostState(target);
    existing.snapshot = makeSnapshot(existing);

    return persistWithThreePointRollback(
      storage,
      prevBuckets,
      prevQuarantined,
      rootCorrupted,
      rootCorruptedReason,
      rawCorruptedSnapshot,
      prevReadOk,
      prevRaw,
    );
  }

  /** 明示的な隔離解除（対象作品のみ既定値へ初期化し、他作品の正常データは保持）。 */
  function releaseQuarantine(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): LookDevPostStoreResult {
    hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const storage = resolveStorage(storageOverride);
    const prevBuckets = cloneBucketsMap(buckets);
    const prevQuarantined = cloneQuarantinedMap(quarantined);
    const prevRootCorrupted = rootCorrupted;
    const prevRootReason = rootCorruptedReason;
    const prevRawCorrupted = rawCorruptedSnapshot;
    const { readOk: prevReadOk, prevRaw } = readRawSafe(storage);

    if (rootCorrupted) {
      rootCorrupted = false;
      rootCorruptedReason = null;
      rawCorruptedSnapshot = null;
      buckets = new Map();
      quarantined = new Map();
    }
    quarantined.delete(key);
    buckets.set(key, makeBucket(createDefaultLookDevPostState(), [], [], false, null));

    return persistWithThreePointRollback(
      storage,
      prevBuckets,
      prevQuarantined,
      prevRootCorrupted,
      prevRootReason,
      prevRawCorrupted,
      prevReadOk,
      prevRaw,
    );
  }

  function resetMemoryForTests(): void {
    hydrated = false;
    hydratedStorage = undefined;
    rootCorrupted = false;
    rootCorruptedReason = null;
    rawCorruptedSnapshot = null;
    buckets = new Map();
    quarantined = new Map();
    defaultSnapshots.clear();
  }

  return {
    hydrateFromStorage,
    getSnapshot,
    commitMutation,
    undo,
    redo,
    releaseQuarantine,
    resetMemoryForTests,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const defaultLookDevPostStore = createLookDevPostStore();

export function useScene3DLookDevPostSnapshot(
  projectId: string | null | undefined,
  storageOverride?: Storage | null,
): LookDevPostProjectSnapshot {
  return useSyncExternalStore(
    defaultLookDevPostStore.subscribe,
    () => defaultLookDevPostStore.getSnapshot(projectId, storageOverride),
    () => defaultLookDevPostStore.getSnapshot(projectId, storageOverride),
  );
}
