import { useSyncExternalStore } from "react";
import {
  buildDefaultSnapshotName,
  extractSnapshotMetricsSummary,
  loadSnapshotEnvelopeFromStorage,
  type PersistedSnapshotStoreEnvelope,
  type ProjectSnapshotPayload,
  type ProjectSnapshotRecord,
  persistSnapshotEnvelopeToStorage,
  type SnapshotMetricsSummary,
  type SnapshotWorkspaceKind,
  type StorageLike,
  safeDeepClone,
} from "./snapshotCompareEngine";

export type CompareSlotId = "A" | "B";

export interface SnapshotCompareState {
  readonly projectId: string;
  readonly snapshots: readonly ProjectSnapshotRecord[];
  readonly slotAId: string | null;
  readonly slotBId: string | null;
  readonly activeSlot: CompareSlotId | null;
  readonly lastRestoredSnapshotId: string | null;
  readonly storageWarning: string | null;
  readonly revision: number;
}

export interface CaptureSnapshotOptions {
  readonly createdAt?: Date;
  readonly summary?: Partial<SnapshotMetricsSummary>;
}

export interface ToggleCompareSlotResult {
  readonly slot: CompareSlotId;
  readonly snapshot: ProjectSnapshotRecord;
}

export interface CreateSnapshotCompareStoreOptions {
  readonly projectId: string;
  readonly storage?: StorageLike | null;
  readonly now?: () => Date;
}

export interface SnapshotCompareStore {
  readonly projectId: string;
  readonly storageKey: string;
  getState(): SnapshotCompareState;
  getSnapshotById(id: string): ProjectSnapshotRecord | null;
  captureSnapshot(
    name: string,
    note: string,
    workspace: SnapshotWorkspaceKind,
    payload: ProjectSnapshotPayload,
    options?: CaptureSnapshotOptions,
  ): ProjectSnapshotRecord;
  renameSnapshot(id: string, name: string, note?: string): ProjectSnapshotRecord | null;
  deleteSnapshot(id: string): boolean;
  setCompareSlotA(id: string | null): void;
  setCompareSlotB(id: string | null): void;
  toggleActiveCompareSlot(): ToggleCompareSlotResult | null;
  markRestored(id: string): ProjectSnapshotRecord | null;
  reloadFromStorage(): void;
  clearAll(): void;
  subscribe(listener: () => void): () => void;
}

const STORAGE_KEY_PREFIX = "shitateya.history.snapshots.v1:";

export function buildSnapshotStorageKey(projectId: string): string {
  const normalized = projectId.trim() || "default";
  return `${STORAGE_KEY_PREFIX}${normalized}`;
}

function resolveDefaultStorage(): StorageLike | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function cloneRecord(record: ProjectSnapshotRecord): ProjectSnapshotRecord {
  return {
    ...record,
    summary: { ...record.summary },
    payload: safeDeepClone(record.payload),
  };
}

export function createSnapshotCompareStore(
  options: CreateSnapshotCompareStoreOptions,
): SnapshotCompareStore {
  const projectId = options.projectId.trim() || "default";
  const storage = options.storage !== undefined ? options.storage : resolveDefaultStorage();
  const now = options.now ?? (() => new Date());
  const storageKey = buildSnapshotStorageKey(projectId);

  let idCounter = 0;
  const listeners = new Set<() => void>();

  function buildInitialState(): SnapshotCompareState {
    const loaded = loadSnapshotEnvelopeFromStorage(storage, storageKey, projectId);
    if (!loaded) {
      return {
        projectId,
        snapshots: [],
        slotAId: null,
        slotBId: null,
        activeSlot: null,
        lastRestoredSnapshotId: null,
        storageWarning: null,
        revision: 0,
      };
    }
    return {
      projectId,
      snapshots: loaded.snapshots,
      slotAId: loaded.slotAId,
      slotBId: loaded.slotBId,
      activeSlot: loaded.activeSlot,
      lastRestoredSnapshotId: loaded.lastRestoredSnapshotId,
      storageWarning: null,
      revision: 0,
    };
  }

  let state: SnapshotCompareState = buildInitialState();

  function allocateSnapshotId(timestampMs: number): string {
    idCounter += 1;
    const base = `psnap_${timestampMs.toString(36)}_${idCounter}`;
    if (!state.snapshots.some((item) => item.id === base)) {
      return base;
    }
    return `${base}_${Math.random().toString(36).slice(2, 6)}`;
  }

  function toEnvelope(
    next: Omit<SnapshotCompareState, "revision" | "storageWarning">,
  ): PersistedSnapshotStoreEnvelope {
    return {
      version: 1,
      projectId: next.projectId,
      snapshots: next.snapshots,
      slotAId: next.slotAId,
      slotBId: next.slotBId,
      activeSlot: next.activeSlot,
      lastRestoredSnapshotId: next.lastRestoredSnapshotId,
    };
  }

  function commit(
    next: Omit<SnapshotCompareState, "revision" | "storageWarning">,
    shouldPersist = true,
  ): void {
    let storageWarning: string | null = null;
    if (shouldPersist) {
      const persisted = persistSnapshotEnvelopeToStorage(storage, storageKey, toEnvelope(next));
      storageWarning = persisted.warning;
    }
    state = {
      ...next,
      storageWarning,
      revision: state.revision + 1,
    };
    for (const listener of listeners) {
      listener();
    }
  }

  function getSnapshotById(id: string): ProjectSnapshotRecord | null {
    const found = state.snapshots.find((item) => item.id === id);
    return found ? cloneRecord(found) : null;
  }

  function captureSnapshot(
    name: string,
    note: string,
    workspace: SnapshotWorkspaceKind,
    payload: ProjectSnapshotPayload,
    captureOptions: CaptureSnapshotOptions = {},
  ): ProjectSnapshotRecord {
    const createdDate = captureOptions.createdAt ?? now();
    const clonedPayload = safeDeepClone(payload);
    const resolvedName =
      name.trim() || buildDefaultSnapshotName(state.snapshots.length, createdDate);
    const resolvedNote = note.trim();
    const summary = extractSnapshotMetricsSummary(clonedPayload, captureOptions.summary);

    const record: ProjectSnapshotRecord = {
      id: allocateSnapshotId(createdDate.getTime()),
      projectId,
      name: resolvedName,
      note: resolvedNote,
      workspace,
      createdAtIso: createdDate.toISOString(),
      summary,
      payload: clonedPayload,
    };

    commit({
      ...state,
      snapshots: [record, ...state.snapshots],
    });

    return cloneRecord(record);
  }

  function renameSnapshot(id: string, name: string, note?: string): ProjectSnapshotRecord | null {
    const trimmedName = name.trim();
    if (!trimmedName) {
      return null;
    }
    const idx = state.snapshots.findIndex((item) => item.id === id);
    if (idx < 0) {
      return null;
    }
    const existing = state.snapshots[idx];
    const updated: ProjectSnapshotRecord = {
      ...existing,
      name: trimmedName,
      note: note !== undefined ? note.trim() : existing.note,
    };
    const nextSnapshots = state.snapshots.slice();
    nextSnapshots[idx] = updated;
    commit({
      ...state,
      snapshots: nextSnapshots,
    });
    return cloneRecord(updated);
  }

  function deleteSnapshot(id: string): boolean {
    if (!state.snapshots.some((item) => item.id === id)) {
      return false;
    }
    const nextSnapshots = state.snapshots.filter((item) => item.id !== id);
    const nextSlotAId = state.slotAId === id ? null : state.slotAId;
    const nextSlotBId = state.slotBId === id ? null : state.slotBId;
    let nextActiveSlot = state.activeSlot;
    if (nextActiveSlot === "A" && !nextSlotAId) {
      nextActiveSlot = null;
    } else if (nextActiveSlot === "B" && !nextSlotBId) {
      nextActiveSlot = null;
    }
    const nextLastRestored =
      state.lastRestoredSnapshotId === id ? null : state.lastRestoredSnapshotId;

    commit({
      ...state,
      snapshots: nextSnapshots,
      slotAId: nextSlotAId,
      slotBId: nextSlotBId,
      activeSlot: nextActiveSlot,
      lastRestoredSnapshotId: nextLastRestored,
    });
    return true;
  }

  function setCompareSlotA(id: string | null): void {
    const resolvedId = id && state.snapshots.some((item) => item.id === id) ? id : null;
    if (resolvedId === state.slotAId) {
      return;
    }
    const nextActiveSlot =
      resolvedId === null && state.activeSlot === "A" ? null : state.activeSlot;
    commit({
      ...state,
      slotAId: resolvedId,
      activeSlot: nextActiveSlot,
    });
  }

  function setCompareSlotB(id: string | null): void {
    const resolvedId = id && state.snapshots.some((item) => item.id === id) ? id : null;
    if (resolvedId === state.slotBId) {
      return;
    }
    const nextActiveSlot =
      resolvedId === null && state.activeSlot === "B" ? null : state.activeSlot;
    commit({
      ...state,
      slotBId: resolvedId,
      activeSlot: nextActiveSlot,
    });
  }

  function toggleActiveCompareSlot(): ToggleCompareSlotResult | null {
    const snapA = state.slotAId
      ? (state.snapshots.find((item) => item.id === state.slotAId) ?? null)
      : null;
    const snapB = state.slotBId
      ? (state.snapshots.find((item) => item.id === state.slotBId) ?? null)
      : null;

    if (!snapA && !snapB) {
      return null;
    }

    let nextSlot: CompareSlotId;
    let target: ProjectSnapshotRecord;

    if (snapA && snapB) {
      if (state.activeSlot === "A") {
        nextSlot = "B";
        target = snapB;
      } else if (state.activeSlot === "B") {
        nextSlot = "A";
        target = snapA;
      } else if (state.lastRestoredSnapshotId === snapA.id) {
        nextSlot = "B";
        target = snapB;
      } else {
        nextSlot = "A";
        target = snapA;
      }
    } else if (snapA) {
      nextSlot = "A";
      target = snapA;
    } else {
      nextSlot = "B";
      target = snapB as ProjectSnapshotRecord;
    }

    commit({
      ...state,
      activeSlot: nextSlot,
      lastRestoredSnapshotId: target.id,
    });

    return {
      slot: nextSlot,
      snapshot: cloneRecord(target),
    };
  }

  function markRestored(id: string): ProjectSnapshotRecord | null {
    const target = state.snapshots.find((item) => item.id === id);
    if (!target) {
      return null;
    }
    let nextActiveSlot = state.activeSlot;
    if (state.slotAId === id && state.slotBId !== id) {
      nextActiveSlot = "A";
    } else if (state.slotBId === id && state.slotAId !== id) {
      nextActiveSlot = "B";
    } else if (state.slotAId !== id && state.slotBId !== id) {
      nextActiveSlot = null;
    }

    commit({
      ...state,
      activeSlot: nextActiveSlot,
      lastRestoredSnapshotId: target.id,
    });

    return cloneRecord(target);
  }

  function reloadFromStorage(): void {
    const loaded = loadSnapshotEnvelopeFromStorage(storage, storageKey, projectId);
    commit(
      {
        projectId,
        snapshots: loaded?.snapshots ?? [],
        slotAId: loaded?.slotAId ?? null,
        slotBId: loaded?.slotBId ?? null,
        activeSlot: loaded?.activeSlot ?? null,
        lastRestoredSnapshotId: loaded?.lastRestoredSnapshotId ?? null,
      },
      false,
    );
  }

  function clearAll(): void {
    commit({
      projectId,
      snapshots: [],
      slotAId: null,
      slotBId: null,
      activeSlot: null,
      lastRestoredSnapshotId: null,
    });
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    projectId,
    storageKey,
    getState: () => state,
    getSnapshotById,
    captureSnapshot,
    renameSnapshot,
    deleteSnapshot,
    setCompareSlotA,
    setCompareSlotB,
    toggleActiveCompareSlot,
    markRestored,
    reloadFromStorage,
    clearAll,
    subscribe,
  };
}

const projectStoreCache = new Map<string, SnapshotCompareStore>();

export function getProjectSnapshotCompareStore(projectId: string): SnapshotCompareStore {
  const normalized = projectId.trim() || "default";
  const existing = projectStoreCache.get(normalized);
  if (existing) {
    return existing;
  }
  const created = createSnapshotCompareStore({ projectId: normalized });
  projectStoreCache.set(normalized, created);
  return created;
}

export function resetProjectSnapshotCompareStoreCache(): void {
  projectStoreCache.clear();
}

export function useSnapshotCompareState(store: SnapshotCompareStore): SnapshotCompareState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
