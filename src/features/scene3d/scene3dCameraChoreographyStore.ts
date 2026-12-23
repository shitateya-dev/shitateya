/**
 * 3D マルチキーフレーム・カメラ軌道演出＆AOV 検品設定の作品別永続化ストア。
 * - `projectId` 名前空間分離
 * - `useSyncExternalStore` による参照安定購読
 * - 50 段 Undo/Redo
 * - 未ハイドレート時の他作品データ保護（commitMutation/undo/redo 先頭で必ず hydrate）
 * - 合算ストレージ復元上限分離（4 MiB / 100,000 nodes）＋作品単位破損隔離
 * - 書き込み例外・読み戻し不一致・二次例外耐性のある 3 点ロールバック
 */

import { useSyncExternalStore } from "react";
import {
  cloneCameraAovState,
  createDefaultCameraAovState,
  type Scene3DCameraAovState,
  STORAGE_JSON_LIMITS,
  validateScene3DCameraAovStateObject,
  validateStrictJsonText,
} from "./scene3dCameraChoreographyEngine";

export const CAMERA_AOV_STORAGE_KEY = "shitateya.scene3dCameraAov.v1";
export const MAX_CHOREO_HISTORY_STEPS = 50;
const DEFAULT_PROJECT_KEY = "__default__";

export interface CameraAovProjectSnapshot {
  readonly state: Scene3DCameraAovState;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly loadCorrupted: boolean;
}

export interface CameraAovStoreResult {
  readonly ok: boolean;
  readonly error?: string;
}

interface InternalProjectBucket {
  state: Scene3DCameraAovState;
  undoStack: Scene3DCameraAovState[];
  redoStack: Scene3DCameraAovState[];
  loadCorrupted: boolean;
  snapshot: CameraAovProjectSnapshot;
}

interface PersistedEnvelope {
  readonly version: 1;
  readonly projects: Record<string, Scene3DCameraAovState>;
}

function resolveProjectKey(projectId: string | null | undefined): string {
  const trimmed = typeof projectId === "string" ? projectId.trim() : "";
  return trimmed.length > 0 ? trimmed : DEFAULT_PROJECT_KEY;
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

function makeSnapshot(bucket: InternalProjectBucket): CameraAovProjectSnapshot {
  return {
    state: cloneCameraAovState(bucket.state),
    undoCount: bucket.undoStack.length,
    redoCount: bucket.redoStack.length,
    loadCorrupted: bucket.loadCorrupted,
  };
}

function makeBucket(
  state: Scene3DCameraAovState,
  undoStack: Scene3DCameraAovState[] = [],
  redoStack: Scene3DCameraAovState[] = [],
  loadCorrupted = false,
): InternalProjectBucket {
  const bucket: InternalProjectBucket = {
    state: cloneCameraAovState(state),
    undoStack: undoStack.map(cloneCameraAovState),
    redoStack: redoStack.map(cloneCameraAovState),
    loadCorrupted,
    snapshot: {
      state: cloneCameraAovState(state),
      undoCount: undoStack.length,
      redoCount: redoStack.length,
      loadCorrupted,
    },
  };
  return bucket;
}

function serializeBuckets(buckets: Map<string, InternalProjectBucket>): string {
  const projects: Record<string, Scene3DCameraAovState> = Object.create(null);
  for (const [key, bucket] of buckets.entries()) {
    projects[key] = cloneCameraAovState(bucket.state);
  }
  const envelope: PersistedEnvelope = { version: 1, projects };
  return JSON.stringify(envelope);
}

/**
 * テスト分離・複数ストアインスタンス検証用のファクトリ。
 * グローバル既定インスタンスは `defaultCameraAovStore` をエクスポートする。
 */
export function createCameraAovStore(defaultStorageOverride?: Storage | null) {
  let hydrated = false;
  let hydratedStorage: Storage | null | undefined;
  let rootCorrupted = false;
  let buckets = new Map<string, InternalProjectBucket>();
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
    let nextRootCorrupted = false;
    if (storage) {
      try {
        const raw = storage.getItem(CAMERA_AOV_STORAGE_KEY);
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
              const entry = projectsObj[key];
              if (entry && typeof entry === "object" && !Array.isArray(entry)) {
                const validated = validateScene3DCameraAovStateObject(
                  entry as Record<string, unknown>,
                );
                if (validated.ok) {
                  nextBuckets.set(key, makeBucket(validated.state));
                } else {
                  // 破損した単一作品のみ隔離し、他作品の正常データは保持する
                  nextBuckets.set(key, makeBucket(createDefaultCameraAovState(), [], [], true));
                }
              } else {
                nextBuckets.set(key, makeBucket(createDefaultCameraAovState(), [], [], true));
              }
            }
          } else {
            nextRootCorrupted = true;
            nextBuckets.set(
              DEFAULT_PROJECT_KEY,
              makeBucket(createDefaultCameraAovState(), [], [], true),
            );
          }
        }
      } catch {
        nextRootCorrupted = true;
        nextBuckets.set(
          DEFAULT_PROJECT_KEY,
          makeBucket(createDefaultCameraAovState(), [], [], true),
        );
      }
    }

    buckets = nextBuckets;
    rootCorrupted = nextRootCorrupted;
    hydrated = true;
    hydratedStorage = storage;
  }

  function readBucketImmutable(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): CameraAovProjectSnapshot {
    hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const existing = buckets.get(key);
    if (existing) return existing.snapshot;
    // 読み取り関数では buckets を破壊変更しない
    let cached = defaultSnapshots.get(key);
    if (!cached || cached.loadCorrupted !== rootCorrupted) {
      cached = {
        state: createDefaultCameraAovState(),
        undoCount: 0,
        redoCount: 0,
        loadCorrupted: rootCorrupted,
      };
      defaultSnapshots.set(key, cached);
    }
    return cached;
  }

  const defaultSnapshots = new Map<string, CameraAovProjectSnapshot>();

  function getOrCreateBucketForWrite(projectKey: string): InternalProjectBucket {
    let bucket = buckets.get(projectKey);
    if (!bucket) {
      bucket = makeBucket(createDefaultCameraAovState());
      buckets.set(projectKey, bucket);
    }
    return bucket;
  }

  function cloneBucketsMap(
    source: Map<string, InternalProjectBucket>,
  ): Map<string, InternalProjectBucket> {
    const out = new Map<string, InternalProjectBucket>();
    for (const [key, b] of source.entries()) {
      out.set(key, makeBucket(b.state, b.undoStack, b.redoStack, b.loadCorrupted));
    }
    return out;
  }

  function persistWithThreePointRollback(
    storage: Storage | null,
    prevBuckets: Map<string, InternalProjectBucket>,
    knownGoodSerialized: string | null,
    prevRawExisted: boolean,
  ): CameraAovStoreResult {
    if (!storage) {
      notifyListeners();
      return { ok: true };
    }

    const nextSerialized = serializeBuckets(buckets);
    const restoreStorage = () => {
      try {
        if (!prevRawExisted) {
          storage.removeItem(CAMERA_AOV_STORAGE_KEY);
        } else if (knownGoodSerialized !== null) {
          storage.setItem(CAMERA_AOV_STORAGE_KEY, knownGoodSerialized);
        }
      } catch {
        // ロールバック二次例外は握りつぶし、メモリ・履歴復元とエラー返却を優先する
      }
    };

    try {
      storage.setItem(CAMERA_AOV_STORAGE_KEY, nextSerialized);
      const readBack = storage.getItem(CAMERA_AOV_STORAGE_KEY);
      if (readBack !== nextSerialized) {
        restoreStorage();
        buckets = prevBuckets;
        notifyListeners();
        return {
          ok: false,
          error: "保存結果の読み戻し検証に失敗したため直前の状態へ戻しました。",
        };
      }
    } catch {
      restoreStorage();
      buckets = prevBuckets;
      notifyListeners();
      return {
        ok: false,
        error: "ストレージ書き込みに失敗したため直前の状態へ戻しました。",
      };
    }

    notifyListeners();
    return { ok: true };
  }

  function commitMutation(
    projectId: string | null | undefined,
    updater: (prev: Scene3DCameraAovState) => Scene3DCameraAovState,
    options?: {
      readonly recordHistory?: boolean;
      readonly storage?: Storage | null;
    },
  ): CameraAovStoreResult {
    // 必ずハイドレート完了後に prevBuckets を退避し、他作品データ消失を防止する
    hydrateFromStorage(options?.storage);
    const storage = resolveStorage(options?.storage);
    const key = resolveProjectKey(projectId);
    const prevBuckets = cloneBucketsMap(buckets);

    let prevRawExisted = false;
    if (storage) {
      try {
        prevRawExisted = storage.getItem(CAMERA_AOV_STORAGE_KEY) !== null;
      } catch {
        prevRawExisted = false;
      }
    }
    const knownGoodSerialized = prevRawExisted ? serializeBuckets(prevBuckets) : null;

    const bucket = getOrCreateBucketForWrite(key);
    const prevState = cloneCameraAovState(bucket.state);
    const nextState = cloneCameraAovState(updater(prevState));
    const recordHistory = options?.recordHistory !== false;

    if (recordHistory) {
      bucket.undoStack = [...bucket.undoStack, prevState].slice(-MAX_CHOREO_HISTORY_STEPS);
      bucket.redoStack = [];
    }
    bucket.state = nextState;
    bucket.loadCorrupted = false;
    bucket.snapshot = makeSnapshot(bucket);
    rootCorrupted = false;

    return persistWithThreePointRollback(storage, prevBuckets, knownGoodSerialized, prevRawExisted);
  }

  function undo(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): CameraAovStoreResult {
    hydrateFromStorage(storageOverride);
    const storage = resolveStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const existing = buckets.get(key);
    if (!existing || existing.undoStack.length === 0) {
      return { ok: false, error: "元に戻せる操作がありません。" };
    }

    const prevBuckets = cloneBucketsMap(buckets);
    let prevRawExisted = false;
    if (storage) {
      try {
        prevRawExisted = storage.getItem(CAMERA_AOV_STORAGE_KEY) !== null;
      } catch {
        prevRawExisted = false;
      }
    }
    const knownGoodSerialized = prevRawExisted ? serializeBuckets(prevBuckets) : null;

    const target = existing.undoStack[existing.undoStack.length - 1];
    existing.undoStack = existing.undoStack.slice(0, -1);
    existing.redoStack = [...existing.redoStack, cloneCameraAovState(existing.state)].slice(
      -MAX_CHOREO_HISTORY_STEPS,
    );
    existing.state = cloneCameraAovState(target);
    existing.loadCorrupted = false;
    existing.snapshot = makeSnapshot(existing);

    return persistWithThreePointRollback(storage, prevBuckets, knownGoodSerialized, prevRawExisted);
  }

  function redo(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): CameraAovStoreResult {
    hydrateFromStorage(storageOverride);
    const storage = resolveStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const existing = buckets.get(key);
    if (!existing || existing.redoStack.length === 0) {
      return { ok: false, error: "やり直せる操作がありません。" };
    }

    const prevBuckets = cloneBucketsMap(buckets);
    let prevRawExisted = false;
    if (storage) {
      try {
        prevRawExisted = storage.getItem(CAMERA_AOV_STORAGE_KEY) !== null;
      } catch {
        prevRawExisted = false;
      }
    }
    const knownGoodSerialized = prevRawExisted ? serializeBuckets(prevBuckets) : null;

    const target = existing.redoStack[existing.redoStack.length - 1];
    existing.redoStack = existing.redoStack.slice(0, -1);
    existing.undoStack = [...existing.undoStack, cloneCameraAovState(existing.state)].slice(
      -MAX_CHOREO_HISTORY_STEPS,
    );
    existing.state = cloneCameraAovState(target);
    existing.loadCorrupted = false;
    existing.snapshot = makeSnapshot(existing);

    return persistWithThreePointRollback(storage, prevBuckets, knownGoodSerialized, prevRawExisted);
  }

  function resetMemoryForTests(): void {
    hydrated = false;
    hydratedStorage = undefined;
    rootCorrupted = false;
    buckets = new Map();
    defaultSnapshots.clear();
  }

  return {
    hydrateFromStorage,
    getSnapshot: readBucketImmutable,
    commitMutation,
    undo,
    redo,
    resetMemoryForTests,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const defaultCameraAovStore = createCameraAovStore();

export function useScene3DCameraAovSnapshot(
  projectId: string | null | undefined,
  storageOverride?: Storage | null,
): CameraAovProjectSnapshot {
  return useSyncExternalStore(
    defaultCameraAovStore.subscribe,
    () => defaultCameraAovStore.getSnapshot(projectId, storageOverride),
    () => defaultCameraAovStore.getSnapshot(projectId, storageOverride),
  );
}
