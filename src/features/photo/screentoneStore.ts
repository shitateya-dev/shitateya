import { useSyncExternalStore } from "react";
import {
  buildDuplicateLayerName,
  cloneProjectData,
  createDefaultLayer,
  createDefaultProjectData,
  generateLayerId,
  MAX_HISTORY_STEPS,
  MAX_LAYERS_PER_PROJECT,
  parseSharePackJson,
  projectDataEqual,
  SCREENTONE_BUILTIN_PRESETS,
  SCREENTONE_STORAGE_KEY,
  SCREENTONE_VERSION,
  type ScreentoneLayer,
  type ScreentoneLayerKind,
  type ScreentoneProjectData,
  STORAGE_JSON_LIMITS,
  scanRawJsonSafety,
  scanStorageEnvelopeSafety,
  validateLayerName,
  validateProjectDataObject,
} from "./screentoneEngine";

const DEFAULT_PROJECT_KEY = "__default__";

export interface ScreentoneProjectSnapshot {
  readonly data: ScreentoneProjectData;
  readonly undoStack: readonly ScreentoneProjectData[];
  readonly redoStack: readonly ScreentoneProjectData[];
  readonly loadCorrupted: boolean;
}

export interface ScreentoneMutationResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly message?: string;
  readonly layerId?: string;
}

interface InternalProjectBucket {
  data: ScreentoneProjectData;
  undoStack: ScreentoneProjectData[];
  redoStack: ScreentoneProjectData[];
  loadCorrupted: boolean;
  snapshot: ScreentoneProjectSnapshot;
}

interface StorageEnvelopeV1 {
  readonly version: 1;
  readonly projects: Record<string, ScreentoneProjectData>;
}

const listeners = new Set<() => void>();
let buckets = new Map<string, InternalProjectBucket>();
let activeStorageRef: Storage | null = null;
let hydrated = false;
let lastKnownGoodRaw: string | null = null;
let globalCorrupted = false;

// Read-only fallback snapshots (never mutate `buckets` during reads!)
const EMPTY_SNAPSHOT_NORMAL: ScreentoneProjectSnapshot = {
  data: createDefaultProjectData(),
  undoStack: [],
  redoStack: [],
  loadCorrupted: false,
};
const EMPTY_SNAPSHOT_CORRUPTED: ScreentoneProjectSnapshot = {
  data: createDefaultProjectData(),
  undoStack: [],
  redoStack: [],
  loadCorrupted: true,
};
let readOnlyCacheRaw: string | null | undefined;
let readOnlyCacheStorage: Storage | null = null;
let readOnlyCacheCorrupted = false;
let readOnlyCacheMap = new Map<string, ScreentoneProjectSnapshot>();

function resolveProjectKey(projectId: string | null | undefined): string {
  return projectId && projectId.trim().length > 0 ? projectId.trim() : DEFAULT_PROJECT_KEY;
}

function getDefaultStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) return null;
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function resolveStorage(storageOverride?: Storage | null): Storage | null {
  return storageOverride !== undefined ? storageOverride : getDefaultStorage();
}

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function makeSnapshot(bucket: {
  data: ScreentoneProjectData;
  undoStack: ScreentoneProjectData[];
  redoStack: ScreentoneProjectData[];
  loadCorrupted: boolean;
}): ScreentoneProjectSnapshot {
  return {
    data: cloneProjectData(bucket.data),
    undoStack: bucket.undoStack.map(cloneProjectData),
    redoStack: bucket.redoStack.map(cloneProjectData),
    loadCorrupted: bucket.loadCorrupted,
  };
}

function cloneBucketsMap(
  src: Map<string, InternalProjectBucket>,
): Map<string, InternalProjectBucket> {
  const copy = new Map<string, InternalProjectBucket>();
  for (const [key, b] of src.entries()) {
    const clonedData = cloneProjectData(b.data);
    const clonedUndo = b.undoStack.map(cloneProjectData);
    const clonedRedo = b.redoStack.map(cloneProjectData);
    copy.set(key, {
      data: clonedData,
      undoStack: clonedUndo,
      redoStack: clonedRedo,
      loadCorrupted: b.loadCorrupted,
      snapshot: makeSnapshot({
        data: clonedData,
        undoStack: clonedUndo,
        redoStack: clonedRedo,
        loadCorrupted: b.loadCorrupted,
      }),
    });
  }
  return copy;
}

function parseEnvelopeFromRaw(raw: string | null): {
  readonly parsedBuckets: Map<string, InternalProjectBucket>;
  readonly knownGoodRaw: string | null;
  readonly envelopeCorrupted: boolean;
} {
  const out = new Map<string, InternalProjectBucket>();
  if (raw === null) {
    return { parsedBuckets: out, knownGoodRaw: null, envelopeCorrupted: false };
  }
  const scanRes = scanStorageEnvelopeSafety(raw, STORAGE_JSON_LIMITS);
  if (!scanRes.ok) {
    return { parsedBuckets: out, knownGoodRaw: null, envelopeCorrupted: true };
  }

  const cleanProjects: Record<string, ScreentoneProjectData> = {};
  let hasAnyCleanProject = false;

  for (const key of scanRes.quarantinedProjectKeys) {
    const fallbackData = createDefaultProjectData();
    out.set(key, {
      data: fallbackData,
      undoStack: [],
      redoStack: [],
      loadCorrupted: true,
      snapshot: makeSnapshot({
        data: fallbackData,
        undoStack: [],
        redoStack: [],
        loadCorrupted: true,
      }),
    });
  }

  for (const [key, entryRaw] of scanRes.cleanProjectEntries.entries()) {
    let parsedEntry: unknown;
    try {
      parsedEntry = JSON.parse(entryRaw);
    } catch {
      const fallbackData = createDefaultProjectData();
      out.set(key, {
        data: fallbackData,
        undoStack: [],
        redoStack: [],
        loadCorrupted: true,
        snapshot: makeSnapshot({
          data: fallbackData,
          undoStack: [],
          redoStack: [],
          loadCorrupted: true,
        }),
      });
      continue;
    }

    const res = validateProjectDataObject(parsedEntry);
    if (res.ok && res.value) {
      cleanProjects[key] = res.value;
      hasAnyCleanProject = true;
      out.set(key, {
        data: cloneProjectData(res.value),
        undoStack: [],
        redoStack: [],
        loadCorrupted: false,
        snapshot: makeSnapshot({
          data: res.value,
          undoStack: [],
          redoStack: [],
          loadCorrupted: false,
        }),
      });
    } else {
      const fallbackData = createDefaultProjectData();
      out.set(key, {
        data: fallbackData,
        undoStack: [],
        redoStack: [],
        loadCorrupted: true,
        snapshot: makeSnapshot({
          data: fallbackData,
          undoStack: [],
          redoStack: [],
          loadCorrupted: true,
        }),
      });
    }
  }

  const knownGood = hasAnyCleanProject
    ? JSON.stringify({ version: SCREENTONE_VERSION, projects: cleanProjects })
    : scanRes.quarantinedProjectKeys.size === 0 && out.size === 0
      ? JSON.stringify({ version: SCREENTONE_VERSION, projects: {} })
      : null;

  return {
    parsedBuckets: out,
    knownGoodRaw: knownGood,
    envelopeCorrupted: false,
  };
}

function hydrateFromStorage(storageOverride?: Storage | null): Storage | null {
  const storage = resolveStorage(storageOverride);
  if (storage !== activeStorageRef) {
    activeStorageRef = storage;
    hydrated = false;
    buckets = new Map();
    lastKnownGoodRaw = null;
    globalCorrupted = false;
  }
  if (hydrated) return storage;
  if (!storage) {
    hydrated = true;
    return null;
  }

  let raw: string | null = null;
  try {
    raw = storage.getItem(SCREENTONE_STORAGE_KEY);
  } catch {
    hydrated = true;
    lastKnownGoodRaw = null;
    globalCorrupted = true;
    return storage;
  }

  const result = parseEnvelopeFromRaw(raw);
  buckets = result.parsedBuckets;
  lastKnownGoodRaw = result.knownGoodRaw;
  globalCorrupted = result.envelopeCorrupted;
  hydrated = true;
  return storage;
}

function serializeEnvelope(map: Map<string, InternalProjectBucket>): string {
  const projects: Record<string, ScreentoneProjectData> = {};
  for (const [k, b] of map.entries()) {
    projects[k] = cloneProjectData(b.data);
  }
  const envelope: StorageEnvelopeV1 = {
    version: SCREENTONE_VERSION,
    projects,
  };
  return JSON.stringify(envelope);
}

function restoreStorageSafely(storage: Storage, knownGood: string | null): void {
  try {
    if (knownGood === null) {
      storage.removeItem(SCREENTONE_STORAGE_KEY);
    } else {
      storage.setItem(SCREENTONE_STORAGE_KEY, knownGood);
    }
  } catch {
    // Absorb secondary rollback failure so in-memory rollback still completes safely.
  }
}

function getOrCreateWorkingBucket(projectKey: string): InternalProjectBucket {
  let b = buckets.get(projectKey);
  if (!b) {
    const d = createDefaultProjectData();
    b = {
      data: d,
      undoStack: [],
      redoStack: [],
      loadCorrupted: false,
      snapshot: makeSnapshot({ data: d, undoStack: [], redoStack: [], loadCorrupted: false }),
    };
    buckets.set(projectKey, b);
  }
  return b;
}

function commitWithRollback(
  projectKey: string,
  prevBuckets: Map<string, InternalProjectBucket>,
  prevKnownGoodRaw: string | null,
  prevGlobalCorrupted: boolean,
  nextData: ScreentoneProjectData,
  nextUndo: ScreentoneProjectData[],
  nextRedo: ScreentoneProjectData[],
  storage: Storage | null,
): ScreentoneMutationResult {
  const working = getOrCreateWorkingBucket(projectKey);
  working.data = cloneProjectData(nextData);
  working.undoStack = nextUndo.map(cloneProjectData);
  working.redoStack = nextRedo.map(cloneProjectData);
  working.loadCorrupted = false;
  working.snapshot = makeSnapshot(working);

  const serialized = serializeEnvelope(buckets);
  const safety = scanRawJsonSafety(serialized, STORAGE_JSON_LIMITS);
  if (!safety.ok) {
    buckets = prevBuckets;
    lastKnownGoodRaw = prevKnownGoodRaw;
    globalCorrupted = prevGlobalCorrupted;
    notifyListeners();
    return {
      ok: false,
      error: "保存容量上限を超えたため直前の状態へ戻しました。",
    };
  }

  if (storage) {
    try {
      storage.setItem(SCREENTONE_STORAGE_KEY, serialized);
      const readBack = storage.getItem(SCREENTONE_STORAGE_KEY);
      if (readBack !== serialized) {
        restoreStorageSafely(storage, prevKnownGoodRaw);
        buckets = prevBuckets;
        lastKnownGoodRaw = prevKnownGoodRaw;
        globalCorrupted = prevGlobalCorrupted;
        notifyListeners();
        return {
          ok: false,
          error: "保存結果の読み戻し検証に失敗したため直前の状態へ戻しました。",
        };
      }
    } catch {
      restoreStorageSafely(storage, prevKnownGoodRaw);
      buckets = prevBuckets;
      lastKnownGoodRaw = prevKnownGoodRaw;
      globalCorrupted = prevGlobalCorrupted;
      notifyListeners();
      return {
        ok: false,
        error: "ストレージ書き込みに失敗したため直前の状態へ戻しました。",
      };
    }
  }

  lastKnownGoodRaw = serialized;
  globalCorrupted = false;
  readOnlyCacheRaw = undefined;
  notifyListeners();
  return { ok: true };
}

function commitMutation(
  projectId: string | null | undefined,
  nextData: ScreentoneProjectData,
  recordHistory: boolean,
  storageOverride?: Storage | null,
): ScreentoneMutationResult {
  // Always hydrate BEFORE capturing prevBuckets so unhydrated writes never wipe other projects!
  const storage = hydrateFromStorage(storageOverride);
  const key = resolveProjectKey(projectId);
  const prevBuckets = cloneBucketsMap(buckets);
  const prevKnownGoodRaw = lastKnownGoodRaw;
  const prevGlobalCorrupted = globalCorrupted;

  const current = prevBuckets.get(key);
  const curData = current ? current.data : createDefaultProjectData();
  const curUndo = current ? current.undoStack : [];
  const curRedo = current ? current.redoStack : [];

  const nextUndo = recordHistory
    ? [...curUndo, cloneProjectData(curData)].slice(-MAX_HISTORY_STEPS)
    : curUndo;
  const nextRedo = recordHistory ? [] : curRedo;

  return commitWithRollback(
    key,
    prevBuckets,
    prevKnownGoodRaw,
    prevGlobalCorrupted,
    nextData,
    nextUndo,
    nextRedo,
    storage,
  );
}

export function subscribeScreentone(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Pure non-destructive snapshot read: NEVER mutates `buckets` or persists anything.
 */
export function getScreentoneSnapshot(
  projectId: string | null | undefined,
  storageOverride?: Storage | null,
): ScreentoneProjectSnapshot {
  const key = resolveProjectKey(projectId);
  const storage = resolveStorage(storageOverride);

  if (hydrated && storage === activeStorageRef) {
    const existing = buckets.get(key);
    if (existing) return existing.snapshot;
    return globalCorrupted ? EMPTY_SNAPSHOT_CORRUPTED : EMPTY_SNAPSHOT_NORMAL;
  }

  if (!storage) {
    return EMPTY_SNAPSHOT_NORMAL;
  }

  let raw: string | null = null;
  try {
    raw = storage.getItem(SCREENTONE_STORAGE_KEY);
  } catch {
    return EMPTY_SNAPSHOT_CORRUPTED;
  }

  if (storage !== readOnlyCacheStorage || raw !== readOnlyCacheRaw) {
    readOnlyCacheStorage = storage;
    readOnlyCacheRaw = raw;
    readOnlyCacheMap = new Map();
    const parsed = parseEnvelopeFromRaw(raw);
    readOnlyCacheCorrupted = parsed.envelopeCorrupted;
    for (const [k, b] of parsed.parsedBuckets.entries()) {
      readOnlyCacheMap.set(k, b.snapshot);
    }
  }

  return (
    readOnlyCacheMap.get(key) ??
    (readOnlyCacheCorrupted ? EMPTY_SNAPSHOT_CORRUPTED : EMPTY_SNAPSHOT_NORMAL)
  );
}

export function useScreentoneProjectState(
  projectId: string | null | undefined,
  storageOverride?: Storage | null,
): ScreentoneProjectSnapshot {
  return useSyncExternalStore(
    subscribeScreentone,
    () => getScreentoneSnapshot(projectId, storageOverride),
    () => getScreentoneSnapshot(projectId, storageOverride),
  );
}

export const screentoneActions = {
  setEnabled(
    projectId: string | null | undefined,
    enabled: boolean,
    storageOverride?: Storage | null,
  ): ScreentoneMutationResult {
    const storage = hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const cur = buckets.get(key)?.data ?? createDefaultProjectData();
    if (cur.enabled === enabled) return { ok: true };
    const next: ScreentoneProjectData = { ...cloneProjectData(cur), enabled };
    return commitMutation(projectId, next, true, storage);
  },

  setLocked(
    projectId: string | null | undefined,
    locked: boolean,
    storageOverride?: Storage | null,
  ): ScreentoneMutationResult {
    const storage = hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const cur = buckets.get(key)?.data ?? createDefaultProjectData();
    if (cur.locked === locked) return { ok: true };
    const next: ScreentoneProjectData = { ...cloneProjectData(cur), locked };
    return commitMutation(projectId, next, true, storage);
  },

  selectLayer(
    projectId: string | null | undefined,
    layerId: string | null,
    storageOverride?: Storage | null,
  ): ScreentoneMutationResult {
    const storage = hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const cur = buckets.get(key)?.data ?? createDefaultProjectData();
    if (layerId !== null && !cur.layers.some((l) => l.id === layerId)) {
      return { ok: false, error: "指定されたレイヤーが見つかりません。" };
    }
    if (cur.selectedLayerId === layerId) return { ok: true };
    const next: ScreentoneProjectData = { ...cloneProjectData(cur), selectedLayerId: layerId };
    // Selection is a view navigation change and does not pollute Undo history.
    return commitMutation(projectId, next, false, storage);
  },

  addLayer(
    projectId: string | null | undefined,
    kind: ScreentoneLayerKind,
    storageOverride?: Storage | null,
  ): ScreentoneMutationResult {
    const storage = hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const cur = buckets.get(key)?.data ?? createDefaultProjectData();
    if (cur.locked) {
      return { ok: false, error: "スタジオ全体がロック中のためレイヤーを追加できません。" };
    }
    if (cur.layers.length >= MAX_LAYERS_PER_PROJECT) {
      return {
        ok: false,
        error: `レイヤーは最大${MAX_LAYERS_PER_PROJECT}件までです。不要なレイヤーを削除してください。`,
      };
    }
    const existingIds = new Set(cur.layers.map((l) => l.id));
    const idx = cur.layers.length + 1;
    const baseName = kind === "halftone" ? `網点トーン ${idx}` : `集中線・流線 ${idx}`;
    const newLayer = createDefaultLayer(kind, {
      id: generateLayerId(kind, existingIds),
      name: baseName,
    });
    const next: ScreentoneProjectData = {
      ...cloneProjectData(cur),
      enabled: true,
      selectedLayerId: newLayer.id,
      layers: [...cur.layers, newLayer],
    };
    const res = commitMutation(projectId, next, true, storage);
    return res.ok
      ? { ...res, layerId: newLayer.id, message: `「${newLayer.name}」を追加しました。` }
      : res;
  },

  duplicateLayer(
    projectId: string | null | undefined,
    layerId: string,
    storageOverride?: Storage | null,
  ): ScreentoneMutationResult {
    const storage = hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const cur = buckets.get(key)?.data ?? createDefaultProjectData();
    if (cur.locked) {
      return { ok: false, error: "スタジオ全体がロック中のため複製できません。" };
    }
    if (cur.layers.length >= MAX_LAYERS_PER_PROJECT) {
      return {
        ok: false,
        error: `レイヤーは最大${MAX_LAYERS_PER_PROJECT}件までです。不要なレイヤーを削除してください。`,
      };
    }
    const idx = cur.layers.findIndex((l) => l.id === layerId);
    if (idx < 0) {
      return { ok: false, error: "複製対象のレイヤーが見つかりません。" };
    }
    const source = cur.layers[idx];
    const existingIds = new Set(cur.layers.map((l) => l.id));
    const dup: ScreentoneLayer = {
      ...source,
      id: generateLayerId(source.kind, existingIds),
      name: buildDuplicateLayerName(source.name),
      locked: false,
    };
    const nextLayers = [...cur.layers];
    nextLayers.splice(idx + 1, 0, dup);
    const next: ScreentoneProjectData = {
      ...cloneProjectData(cur),
      selectedLayerId: dup.id,
      layers: nextLayers,
    };
    const res = commitMutation(projectId, next, true, storage);
    return res.ok ? { ...res, layerId: dup.id, message: `「${dup.name}」に複製しました。` } : res;
  },

  removeLayer(
    projectId: string | null | undefined,
    layerId: string,
    storageOverride?: Storage | null,
  ): ScreentoneMutationResult {
    const storage = hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const cur = buckets.get(key)?.data ?? createDefaultProjectData();
    const target = cur.layers.find((l) => l.id === layerId);
    if (!target) {
      return { ok: false, error: "削除対象のレイヤーが見つかりません。" };
    }
    if (cur.locked || target.locked) {
      return { ok: false, error: "ロック中のレイヤーは削除できません。" };
    }
    const nextLayers = cur.layers.filter((l) => l.id !== layerId);
    const nextSelected =
      cur.selectedLayerId === layerId
        ? nextLayers.length > 0
          ? nextLayers[nextLayers.length - 1].id
          : null
        : cur.selectedLayerId;
    const next: ScreentoneProjectData = {
      ...cloneProjectData(cur),
      selectedLayerId: nextSelected,
      layers: nextLayers,
    };
    const res = commitMutation(projectId, next, true, storage);
    return res.ok ? { ...res, message: `「${target.name}」を削除しました。` } : res;
  },

  moveLayer(
    projectId: string | null | undefined,
    layerId: string,
    direction: "up" | "down",
    storageOverride?: Storage | null,
  ): ScreentoneMutationResult {
    const storage = hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const cur = buckets.get(key)?.data ?? createDefaultProjectData();
    if (cur.locked) {
      return { ok: false, error: "スタジオ全体がロック中のため並び替えできません。" };
    }
    const idx = cur.layers.findIndex((l) => l.id === layerId);
    if (idx < 0) return { ok: false, error: "対象レイヤーが見つかりません。" };
    // Array index 0 = backmost (bottom), last index = frontmost (top).
    const targetIdx = direction === "up" ? idx + 1 : idx - 1;
    if (targetIdx < 0 || targetIdx >= cur.layers.length) {
      // No-op: do NOT push Undo history.
      return { ok: true };
    }
    const nextLayers = [...cur.layers];
    const [moved] = nextLayers.splice(idx, 1);
    nextLayers.splice(targetIdx, 0, moved);
    const next: ScreentoneProjectData = {
      ...cloneProjectData(cur),
      layers: nextLayers,
    };
    return commitMutation(projectId, next, true, storage);
  },

  renameLayer(
    projectId: string | null | undefined,
    layerId: string,
    rawName: string,
    storageOverride?: Storage | null,
  ): ScreentoneMutationResult {
    const storage = hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const cur = buckets.get(key)?.data ?? createDefaultProjectData();
    const target = cur.layers.find((l) => l.id === layerId);
    if (!target) return { ok: false, error: "対象レイヤーが見つかりません。" };
    if (cur.locked || target.locked) {
      return { ok: false, error: "ロック中のレイヤー名は変更できません。" };
    }
    const nameCheck = validateLayerName(rawName);
    if (!nameCheck.ok || !nameCheck.value) {
      return { ok: false, error: nameCheck.error };
    }
    const nextName = nameCheck.value;
    if (target.name === nextName) return { ok: true };
    const nextLayers = cur.layers.map((l) => (l.id === layerId ? { ...l, name: nextName } : l));
    const next: ScreentoneProjectData = { ...cloneProjectData(cur), layers: nextLayers };
    return commitMutation(projectId, next, true, storage);
  },

  updateLayer(
    projectId: string | null | undefined,
    layerId: string,
    updater: (prev: ScreentoneLayer) => ScreentoneLayer,
    options?: {
      readonly allowWhenLocked?: boolean;
      readonly recordHistory?: boolean;
      readonly storage?: Storage | null;
    },
  ): ScreentoneMutationResult {
    const storage = hydrateFromStorage(options?.storage);
    const key = resolveProjectKey(projectId);
    const cur = buckets.get(key)?.data ?? createDefaultProjectData();
    const idx = cur.layers.findIndex((l) => l.id === layerId);
    if (idx < 0) return { ok: false, error: "対象レイヤーが見つかりません。" };
    const prevLayer = cur.layers[idx];
    if (!options?.allowWhenLocked && (cur.locked || prevLayer.locked)) {
      return { ok: false, error: "ロック中のレイヤーは編集できません。" };
    }
    const nextLayer = updater(prevLayer);
    const nextLayers = cur.layers.map((l, i) => (i === idx ? nextLayer : l));
    const next: ScreentoneProjectData = { ...cloneProjectData(cur), layers: nextLayers };
    if (projectDataEqual(cur, next)) return { ok: true };
    return commitMutation(projectId, next, options?.recordHistory ?? true, storage);
  },

  applyPreset(
    projectId: string | null | undefined,
    presetId: string,
    storageOverride?: Storage | null,
  ): ScreentoneMutationResult {
    const storage = hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const cur = buckets.get(key)?.data ?? createDefaultProjectData();
    if (cur.locked) {
      return { ok: false, error: "スタジオ全体がロック中のためプリセットを適用できません。" };
    }
    const preset = SCREENTONE_BUILTIN_PRESETS.find((p) => p.id === presetId);
    if (!preset) {
      return { ok: false, error: "指定されたプリセットが見つかりません。" };
    }
    const usedIds = new Set<string>();
    const layers = preset.layers.map((l) => {
      const id = generateLayerId(l.kind, usedIds);
      usedIds.add(id);
      return { ...l, id };
    });
    const next: ScreentoneProjectData = {
      version: SCREENTONE_VERSION,
      enabled: preset.enabled,
      locked: false,
      selectedLayerId: layers.length > 0 ? layers[layers.length - 1].id : null,
      layers,
    };
    const res = commitMutation(projectId, next, true, storage);
    return res.ok ? { ...res, message: `プリセット「${preset.name}」を適用しました。` } : res;
  },

  resetProject(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): ScreentoneMutationResult {
    const storage = hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const cur = buckets.get(key)?.data ?? createDefaultProjectData();
    if (cur.locked) {
      return { ok: false, error: "スタジオ全体がロック中のため初期化できません。" };
    }
    const next = createDefaultProjectData();
    if (projectDataEqual(cur, next)) return { ok: true };
    const res = commitMutation(projectId, next, true, storage);
    return res.ok ? { ...res, message: "網点トーン・集中線設定を初期化しました。" } : res;
  },

  importSharePackJson(
    projectId: string | null | undefined,
    rawJson: string,
    storageOverride?: Storage | null,
  ): ScreentoneMutationResult {
    const parsed = parseSharePackJson(rawJson);
    if (!parsed.ok || !parsed.value) {
      return { ok: false, error: parsed.error };
    }
    const storage = hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const cur = buckets.get(key)?.data ?? createDefaultProjectData();
    if (cur.locked) {
      return { ok: false, error: "スタジオ全体がロック中のため読み込めません。" };
    }
    const next: ScreentoneProjectData = {
      version: SCREENTONE_VERSION,
      enabled: parsed.value.enabled,
      locked: parsed.value.locked,
      selectedLayerId: parsed.value.selectedLayerId,
      layers: parsed.value.layers,
    };
    const res = commitMutation(projectId, next, true, storage);
    return res.ok
      ? { ...res, message: `${next.layers.length}件のレイヤーを読み込みました。` }
      : res;
  },

  undo(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): ScreentoneMutationResult {
    const storage = hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const prevBuckets = cloneBucketsMap(buckets);
    const prevKnownGoodRaw = lastKnownGoodRaw;
    const prevGlobalCorrupted = globalCorrupted;
    const cur = prevBuckets.get(key);
    if (!cur || cur.undoStack.length === 0) return { ok: true };

    const restored = cur.undoStack[cur.undoStack.length - 1];
    const nextUndo = cur.undoStack.slice(0, -1);
    const nextRedo = [...cur.redoStack, cloneProjectData(cur.data)].slice(-MAX_HISTORY_STEPS);

    return commitWithRollback(
      key,
      prevBuckets,
      prevKnownGoodRaw,
      prevGlobalCorrupted,
      restored,
      nextUndo,
      nextRedo,
      storage,
    );
  },

  redo(
    projectId: string | null | undefined,
    storageOverride?: Storage | null,
  ): ScreentoneMutationResult {
    const storage = hydrateFromStorage(storageOverride);
    const key = resolveProjectKey(projectId);
    const prevBuckets = cloneBucketsMap(buckets);
    const prevKnownGoodRaw = lastKnownGoodRaw;
    const prevGlobalCorrupted = globalCorrupted;
    const cur = prevBuckets.get(key);
    if (!cur || cur.redoStack.length === 0) return { ok: true };

    const restored = cur.redoStack[cur.redoStack.length - 1];
    const nextRedo = cur.redoStack.slice(0, -1);
    const nextUndo = [...cur.undoStack, cloneProjectData(cur.data)].slice(-MAX_HISTORY_STEPS);

    return commitWithRollback(
      key,
      prevBuckets,
      prevKnownGoodRaw,
      prevGlobalCorrupted,
      restored,
      nextUndo,
      nextRedo,
      storage,
    );
  },

  resetMemoryCacheForTests(): void {
    buckets = new Map();
    hydrated = false;
    activeStorageRef = null;
    lastKnownGoodRaw = null;
    globalCorrupted = false;
    readOnlyCacheRaw = undefined;
    readOnlyCacheStorage = null;
    readOnlyCacheCorrupted = false;
    readOnlyCacheMap = new Map();
    notifyListeners();
  },
};
