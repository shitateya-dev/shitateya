import { useSyncExternalStore } from "react";
import {
  BUILTIN_PRESETS,
  cloneProjectData,
  cloneSettings,
  createDefaultProjectData,
  createDefaultSettings,
  MAX_CUSTOM_PRESETS,
  MAX_HISTORY_STEPS,
  mergeSharePackIntoProjectData,
  PERSPECTIVE_RULER_STORAGE_PREFIX,
  type PerspectiveRulerPreset,
  type PerspectiveRulerProjectData,
  type PerspectiveRulerSettings,
  parseSharePackJson,
  type RulerPresetDuplicateMode,
  sanitizeNoteText,
  sanitizeProjectDataForLoad,
  settingsEqual,
  validatePresetName,
} from "./perspectiveRulerEngine";

const DEFAULT_PROJECT_KEY = "__default__";

export interface PerspectiveRulerProjectSnapshot {
  readonly data: PerspectiveRulerProjectData;
  readonly undoStack: readonly PerspectiveRulerProjectData[];
  readonly redoStack: readonly PerspectiveRulerProjectData[];
  readonly loadCorrupted: boolean;
}

export interface StoreMutationResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly message?: string;
}

interface InternalProjectBucket {
  data: PerspectiveRulerProjectData;
  undoStack: PerspectiveRulerProjectData[];
  redoStack: PerspectiveRulerProjectData[];
  loadCorrupted: boolean;
  snapshot: PerspectiveRulerProjectSnapshot;
}

const buckets = new Map<string, InternalProjectBucket>();
const listeners = new Set<() => void>();

function resolveProjectKey(projectId: string | null | undefined): string {
  return projectId && projectId.trim().length > 0 ? projectId.trim() : DEFAULT_PROJECT_KEY;
}

function resolveStorageKey(projectKey: string): string {
  return `${PERSPECTIVE_RULER_STORAGE_PREFIX}${projectKey}`;
}

function getDefaultStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) return null;
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function makeSnapshot(bucket: {
  data: PerspectiveRulerProjectData;
  undoStack: PerspectiveRulerProjectData[];
  redoStack: PerspectiveRulerProjectData[];
  loadCorrupted: boolean;
}): PerspectiveRulerProjectSnapshot {
  return {
    data: cloneProjectData(bucket.data),
    undoStack: bucket.undoStack.map(cloneProjectData),
    redoStack: bucket.redoStack.map(cloneProjectData),
    loadCorrupted: bucket.loadCorrupted,
  };
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function loadBucketFromStorage(
  projectKey: string,
  storageOverride?: Storage | null,
): InternalProjectBucket {
  const storage = storageOverride !== undefined ? storageOverride : getDefaultStorage();
  let data = createDefaultProjectData();
  let loadCorrupted = false;

  if (storage) {
    try {
      const raw = storage.getItem(resolveStorageKey(projectKey));
      if (raw !== null) {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          loadCorrupted = true;
        } else {
          data = sanitizeProjectDataForLoad(parsed);
        }
      }
    } catch {
      loadCorrupted = true;
      data = createDefaultProjectData();
    }
  }

  const bucket: InternalProjectBucket = {
    data,
    undoStack: [],
    redoStack: [],
    loadCorrupted,
    snapshot: makeSnapshot({ data, undoStack: [], redoStack: [], loadCorrupted }),
  };
  return bucket;
}

function ensureBucket(
  projectId: string | null | undefined,
  storageOverride?: Storage | null,
): InternalProjectBucket {
  const key = resolveProjectKey(projectId);
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = loadBucketFromStorage(key, storageOverride);
    buckets.set(key, bucket);
  }
  return bucket;
}

/**
 * Persists with strict read-back verification. Returns failure if write throws OR
 * read-back text does not match serialized payload byte-for-byte.
 */
function persistWithRollback(
  projectKey: string,
  bucket: InternalProjectBucket,
  prevData: PerspectiveRulerProjectData,
  prevUndo: PerspectiveRulerProjectData[],
  prevRedo: PerspectiveRulerProjectData[],
  nextData: PerspectiveRulerProjectData,
  nextUndo: PerspectiveRulerProjectData[],
  nextRedo: PerspectiveRulerProjectData[],
  storageOverride?: Storage | null,
): StoreMutationResult {
  const storage = storageOverride !== undefined ? storageOverride : getDefaultStorage();
  const storageKey = resolveStorageKey(projectKey);
  const serialized = JSON.stringify(nextData);

  if (storage) {
    let previousRaw: string | null = null;
    try {
      previousRaw = storage.getItem(storageKey);
    } catch {
      previousRaw = null;
    }

    try {
      storage.setItem(storageKey, serialized);
      const readBack = storage.getItem(storageKey);
      if (readBack !== serialized) {
        // Attempt storage restoration to prior raw state
        try {
          if (previousRaw === null) storage.removeItem(storageKey);
          else storage.setItem(storageKey, previousRaw);
        } catch {
          // ignore secondary rollback failure
        }
        // Full in-memory + history rollback
        bucket.data = prevData;
        bucket.undoStack = prevUndo;
        bucket.redoStack = prevRedo;
        bucket.snapshot = makeSnapshot(bucket);
        notifyListeners();
        return {
          ok: false,
          error: "保存結果の読み戻し検証に失敗したため直前の状態へ戻しました。",
        };
      }
    } catch {
      try {
        if (previousRaw === null) storage.removeItem(storageKey);
        else storage.setItem(storageKey, previousRaw);
      } catch {
        // ignore secondary rollback failure
      }
      bucket.data = prevData;
      bucket.undoStack = prevUndo;
      bucket.redoStack = prevRedo;
      bucket.snapshot = makeSnapshot(bucket);
      notifyListeners();
      return {
        ok: false,
        error: "ストレージ書き込みに失敗したため直前の状態へ戻しました。",
      };
    }
  }

  bucket.data = nextData;
  bucket.undoStack = nextUndo;
  bucket.redoStack = nextRedo;
  bucket.loadCorrupted = false;
  bucket.snapshot = makeSnapshot(bucket);
  notifyListeners();
  return { ok: true };
}

function commitProjectData(
  projectId: string | null | undefined,
  nextData: PerspectiveRulerProjectData,
  recordHistory: boolean,
  storageOverride?: Storage | null,
): StoreMutationResult {
  const key = resolveProjectKey(projectId);
  const bucket = ensureBucket(projectId, storageOverride);
  const prevData = cloneProjectData(bucket.data);
  const prevUndo = bucket.undoStack.map(cloneProjectData);
  const prevRedo = bucket.redoStack.map(cloneProjectData);

  const nextUndo = recordHistory ? [...prevUndo, prevData].slice(-MAX_HISTORY_STEPS) : prevUndo;
  const nextRedo = recordHistory ? [] : prevRedo;

  return persistWithRollback(
    key,
    bucket,
    prevData,
    prevUndo,
    prevRedo,
    cloneProjectData(nextData),
    nextUndo,
    nextRedo,
    storageOverride,
  );
}

export function subscribePerspectiveRuler(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getPerspectiveRulerSnapshot(
  projectId: string | null | undefined,
  storageOverride?: Storage | null,
): PerspectiveRulerProjectSnapshot {
  return ensureBucket(projectId, storageOverride).snapshot;
}

export function usePerspectiveRulerProjectState(
  projectId: string | null | undefined,
  storageOverride?: Storage | null,
): PerspectiveRulerProjectSnapshot {
  return useSyncExternalStore(
    subscribePerspectiveRuler,
    () => getPerspectiveRulerSnapshot(projectId, storageOverride),
    () => getPerspectiveRulerSnapshot(projectId, storageOverride),
  );
}

export const perspectiveRulerActions = {
  updateSettings(
    projectId: string | null | undefined,
    updater: (prev: PerspectiveRulerSettings) => PerspectiveRulerSettings,
    options?: { readonly recordHistory?: boolean; readonly storage?: Storage | null },
  ): StoreMutationResult {
    const bucket = ensureBucket(projectId, options?.storage);
    const nextSettings = cloneSettings(updater(cloneSettings(bucket.data.settings)));
    if (settingsEqual(bucket.data.settings, nextSettings)) {
      return { ok: true };
    }
    const nextData: PerspectiveRulerProjectData = {
      ...cloneProjectData(bucket.data),
      settings: nextSettings,
    };
    return commitProjectData(projectId, nextData, options?.recordHistory ?? true, options?.storage);
  },

  resetSettings(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): StoreMutationResult {
    return perspectiveRulerActions.updateSettings(projectId, () => createDefaultSettings(), {
      recordHistory: true,
      storage: storageOverride,
    });
  },

  applyPreset(
    projectId: string | null | undefined,
    presetId: string,
    storageOverride?: Storage | null,
  ): StoreMutationResult {
    const bucket = ensureBucket(projectId, storageOverride);
    const preset =
      BUILTIN_PRESETS.find((p) => p.id === presetId) ??
      bucket.data.customPresets.find((p) => p.id === presetId);
    if (!preset) {
      return { ok: false, error: "指定されたプリセットが見つかりません。" };
    }
    return perspectiveRulerActions.updateSettings(projectId, () => cloneSettings(preset.settings), {
      recordHistory: true,
      storage: storageOverride,
    });
  },

  saveCustomPreset(
    projectId: string | null | undefined,
    rawName: string,
    rawNote = "",
    storageOverride?: Storage | null,
  ): StoreMutationResult {
    const bucket = ensureBucket(projectId, storageOverride);
    if (bucket.data.customPresets.length >= MAX_CUSTOM_PRESETS) {
      return {
        ok: false,
        error: `カスタムプリセットは最大${MAX_CUSTOM_PRESETS}件までです。不要な項目を削除してください。`,
      };
    }
    const nameCheck = validatePresetName(rawName, bucket.data.customPresets);
    if (!nameCheck.ok || !nameCheck.value) {
      return { ok: false, error: nameCheck.error };
    }
    const newPreset: PerspectiveRulerPreset = {
      id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: nameCheck.value,
      note: sanitizeNoteText(rawNote),
      builtin: false,
      settings: cloneSettings(bucket.data.settings),
    };
    const nextData: PerspectiveRulerProjectData = {
      ...cloneProjectData(bucket.data),
      customPresets: [...bucket.data.customPresets, newPreset],
    };
    const res = commitProjectData(projectId, nextData, true, storageOverride);
    return res.ok ? { ...res, message: `プリセット「${newPreset.name}」を保存しました。` } : res;
  },

  deleteCustomPreset(
    projectId: string | null | undefined,
    presetId: string,
    storageOverride?: Storage | null,
  ): StoreMutationResult {
    const bucket = ensureBucket(projectId, storageOverride);
    const exists = bucket.data.customPresets.some((p) => p.id === presetId);
    if (!exists) {
      return { ok: false, error: "削除対象のプリセットが見つかりません。" };
    }
    const nextData: PerspectiveRulerProjectData = {
      ...cloneProjectData(bucket.data),
      customPresets: bucket.data.customPresets.filter((p) => p.id !== presetId),
    };
    return commitProjectData(projectId, nextData, true, storageOverride);
  },

  importSharePackJson(
    projectId: string | null | undefined,
    rawJson: string,
    duplicateMode: RulerPresetDuplicateMode,
    storageOverride?: Storage | null,
  ): StoreMutationResult {
    const parsed = parseSharePackJson(rawJson);
    if (!parsed.ok || !parsed.pack) {
      return { ok: false, error: parsed.error };
    }
    const bucket = ensureBucket(projectId, storageOverride);
    const merged = mergeSharePackIntoProjectData(bucket.data, parsed.pack, duplicateMode);
    if (!merged.ok || !merged.nextData) {
      return { ok: false, error: merged.error };
    }
    if (!merged.activeSettingsApplied && merged.skippedCount > 0) {
      return {
        ok: true,
        message: `重複のため ${merged.skippedCount} 件をスキップしました（現在設定は維持）。`,
      };
    }
    const res = commitProjectData(projectId, merged.nextData, true, storageOverride);
    if (!res.ok) return res;
    return {
      ok: true,
      message: `取り込み完了: 追加 ${merged.importedCount}件 / 上書き ${merged.overwrittenCount}件 / スキップ ${merged.skippedCount}件`,
    };
  },

  undo(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): StoreMutationResult {
    const key = resolveProjectKey(projectId);
    const bucket = ensureBucket(projectId, storageOverride);
    if (bucket.undoStack.length === 0) return { ok: true };
    const prevData = cloneProjectData(bucket.data);
    const prevUndo = bucket.undoStack.map(cloneProjectData);
    const prevRedo = bucket.redoStack.map(cloneProjectData);

    const restored = prevUndo[prevUndo.length - 1];
    const nextUndo = prevUndo.slice(0, -1);
    const nextRedo = [...prevRedo, prevData].slice(-MAX_HISTORY_STEPS);

    return persistWithRollback(
      key,
      bucket,
      prevData,
      prevUndo,
      prevRedo,
      restored,
      nextUndo,
      nextRedo,
      storageOverride,
    );
  },

  redo(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): StoreMutationResult {
    const key = resolveProjectKey(projectId);
    const bucket = ensureBucket(projectId, storageOverride);
    if (bucket.redoStack.length === 0) return { ok: true };
    const prevData = cloneProjectData(bucket.data);
    const prevUndo = bucket.undoStack.map(cloneProjectData);
    const prevRedo = bucket.redoStack.map(cloneProjectData);

    const restored = prevRedo[prevRedo.length - 1];
    const nextRedo = prevRedo.slice(0, -1);
    const nextUndo = [...prevUndo, prevData].slice(-MAX_HISTORY_STEPS);

    return persistWithRollback(
      key,
      bucket,
      prevData,
      prevUndo,
      prevRedo,
      restored,
      nextUndo,
      nextRedo,
      storageOverride,
    );
  },

  /** Test-only helper: drops in-memory caches so next read MUST reload strictly from Storage. */
  resetMemoryCacheForTests(): void {
    buckets.clear();
    notifyListeners();
  },
};
