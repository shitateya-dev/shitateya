export type HistoryWorkspaceKind = "photo" | "timeline" | "audio" | "scene3d";

export type HistoryOriginKind = "user" | "agent" | "system";

export interface HistoryWorkspaceMeta {
  id: HistoryWorkspaceKind;
  label: string;
  shortLabel: string;
  badgeBg: string;
  badgeText: string;
  badgeBorder: string;
}

export const HISTORY_WORKSPACE_META: Readonly<Record<HistoryWorkspaceKind, HistoryWorkspaceMeta>> =
  {
    photo: {
      id: "photo",
      label: "Photo",
      shortLabel: "Photo",
      badgeBg: "#342847",
      badgeText: "#ab87e3",
      badgeBorder: "#8a63c6",
    },
    timeline: {
      id: "timeline",
      label: "Timeline",
      shortLabel: "Timeline",
      badgeBg: "#22354a",
      badgeText: "#63a8eb",
      badgeBorder: "#3b82c4",
    },
    audio: {
      id: "audio",
      label: "Audio",
      shortLabel: "Audio",
      badgeBg: "#1f3b2e",
      badgeText: "#59bf8f",
      badgeBorder: "#3da072",
    },
    scene3d: {
      id: "scene3d",
      label: "3D",
      shortLabel: "3D",
      badgeBg: "#1e3740",
      badgeText: "#5bbad2",
      badgeBorder: "#3a9cb5",
    },
  };

export const HISTORY_WORKSPACE_ORDER: readonly HistoryWorkspaceKind[] = [
  "photo",
  "timeline",
  "audio",
  "scene3d",
];

export const DEFAULT_MAX_HISTORY_ENTRIES = 100;
export const DEFAULT_COALESCE_WINDOW_MS = 800;

export interface HistoryEntry<TSnapshot = unknown> {
  readonly id: string;
  readonly label: string;
  readonly workspace: HistoryWorkspaceKind;
  readonly timestampMs: number;
  readonly summary: string;
  readonly origin: HistoryOriginKind;
  readonly targetId?: string;
  readonly coalesceKey?: string;
  readonly coalescedCount: number;
  readonly snapshot: TSnapshot;
}

export interface NamedHistorySnapshot<TSnapshot = unknown> {
  readonly id: string;
  readonly name: string;
  readonly workspace: HistoryWorkspaceKind;
  readonly createdAtMs: number;
  readonly summary: string;
  readonly sourceEntryId: string | null;
  readonly snapshot: TSnapshot;
}

export interface PushHistoryEntryInput<TSnapshot = unknown> {
  label: string;
  workspace: HistoryWorkspaceKind;
  snapshot: TSnapshot;
  summary?: string;
  timestampMs?: number;
  coalesceKey?: string;
  coalesceWindowMs?: number;
  origin?: HistoryOriginKind;
  targetId?: string;
}

export interface CreateNamedSnapshotOptions<TSnapshot = unknown> {
  snapshot?: TSnapshot;
  workspace?: HistoryWorkspaceKind;
  summary?: string;
  timestampMs?: number;
}

export interface RestoreSnapshotOptions {
  timestampMs?: number;
  origin?: HistoryOriginKind;
}

export interface ClearHistoryOptions {
  keepSnapshots?: boolean;
}

export interface UndoStackSummary {
  readonly totalCount: number;
  readonly maxEntries: number;
  readonly currentIndex: number;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly currentEntryId: string | null;
  readonly currentLabel: string | null;
  readonly currentWorkspace: HistoryWorkspaceKind | null;
  readonly nextUndoLabel: string | null;
  readonly undoTargetLabel: string | null;
  readonly nextRedoLabel: string | null;
  readonly snapshotCount: number;
  readonly activeSnapshotId: string | null;
  readonly workspaceCounts: Readonly<Record<HistoryWorkspaceKind, number>>;
}

export interface HistoryStoreState<TSnapshot = unknown> {
  readonly entries: readonly HistoryEntry<TSnapshot>[];
  readonly currentIndex: number;
  readonly snapshots: readonly NamedHistorySnapshot<TSnapshot>[];
  readonly activeSnapshotId: string | null;
  readonly maxEntries: number;
  readonly coalesceWindowMs: number;
  readonly revision: number;
}

export interface CreateHistoryStoreOptions<TSnapshot = unknown> {
  maxEntries?: number;
  coalesceWindowMs?: number;
  now?: () => number;
  initialEntry?: PushHistoryEntryInput<TSnapshot>;
}

export interface HistoryStore<TSnapshot = unknown> {
  getState(): HistoryStoreState<TSnapshot>;
  getCurrentEntry(): HistoryEntry<TSnapshot> | null;
  getCurrentSnapshot(): TSnapshot | null;
  pushEntry(input: PushHistoryEntryInput<TSnapshot>): HistoryEntry<TSnapshot>;
  undo(): HistoryEntry<TSnapshot> | null;
  redo(): HistoryEntry<TSnapshot> | null;
  jumpToEntry(id: string): HistoryEntry<TSnapshot> | null;
  createNamedSnapshot(
    name: string,
    options?: CreateNamedSnapshotOptions<TSnapshot>,
  ): NamedHistorySnapshot<TSnapshot> | null;
  restoreSnapshot(id: string, options?: RestoreSnapshotOptions): HistoryEntry<TSnapshot> | null;
  renameNamedSnapshot(id: string, name: string): NamedHistorySnapshot<TSnapshot> | null;
  deleteNamedSnapshot(id: string): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  getUndoStackSummary(): UndoStackSummary;
  clearHistory(options?: ClearHistoryOptions): void;
  reset(): void;
  subscribe(listener: () => void): () => void;
}

function cloneSnapshotPayload<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // Fall back to JSON cloning when payload contains non-cloneable metadata
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

function cloneEntry<TSnapshot>(entry: HistoryEntry<TSnapshot>): HistoryEntry<TSnapshot> {
  return {
    ...entry,
    snapshot: cloneSnapshotPayload(entry.snapshot),
  };
}

function cloneNamedSnapshot<TSnapshot>(
  snapshot: NamedHistorySnapshot<TSnapshot>,
): NamedHistorySnapshot<TSnapshot> {
  return {
    ...snapshot,
    snapshot: cloneSnapshotPayload(snapshot.snapshot),
  };
}

export function formatHistoryTimestamp(timestampMs: number): string {
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) {
    return "--:--:--";
  }
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function computeUndoStackSummary<TSnapshot>(
  state: HistoryStoreState<TSnapshot>,
): UndoStackSummary {
  const { entries, currentIndex, snapshots, activeSnapshotId, maxEntries } = state;
  const totalCount = entries.length;
  const hasCurrent = currentIndex >= 0 && currentIndex < totalCount;
  const currentEntry = hasCurrent ? entries[currentIndex] : null;
  const undoCount = hasCurrent ? currentIndex : 0;
  const redoCount = hasCurrent ? totalCount - 1 - currentIndex : 0;
  const canUndoFlag = undoCount > 0;
  const canRedoFlag = redoCount > 0;

  const workspaceCounts: Record<HistoryWorkspaceKind, number> = {
    photo: 0,
    timeline: 0,
    audio: 0,
    scene3d: 0,
  };
  for (const entry of entries) {
    workspaceCounts[entry.workspace] += 1;
  }

  return {
    totalCount,
    maxEntries,
    currentIndex,
    undoCount,
    redoCount,
    canUndo: canUndoFlag,
    canRedo: canRedoFlag,
    currentEntryId: currentEntry?.id ?? null,
    currentLabel: currentEntry?.label ?? null,
    currentWorkspace: currentEntry?.workspace ?? null,
    nextUndoLabel: canUndoFlag && currentEntry ? currentEntry.label : null,
    undoTargetLabel: canUndoFlag ? (entries[currentIndex - 1]?.label ?? null) : null,
    nextRedoLabel: canRedoFlag ? (entries[currentIndex + 1]?.label ?? null) : null,
    snapshotCount: snapshots.length,
    activeSnapshotId,
    workspaceCounts,
  };
}

export function createHistoryStore<TSnapshot = unknown>(
  options: CreateHistoryStoreOptions<TSnapshot> = {},
): HistoryStore<TSnapshot> {
  const maxEntries = Math.max(1, Math.floor(options.maxEntries ?? DEFAULT_MAX_HISTORY_ENTRIES));
  const defaultCoalesceWindowMs = Math.max(
    0,
    Math.floor(options.coalesceWindowMs ?? DEFAULT_COALESCE_WINDOW_MS),
  );
  const now = options.now ?? (() => Date.now());

  let entrySequence = 0;
  let snapshotSequence = 0;
  const listeners = new Set<() => void>();

  let state: HistoryStoreState<TSnapshot> = {
    entries: [],
    currentIndex: -1,
    snapshots: [],
    activeSnapshotId: null,
    maxEntries,
    coalesceWindowMs: defaultCoalesceWindowMs,
    revision: 0,
  };

  function commit(next: Omit<HistoryStoreState<TSnapshot>, "revision">) {
    state = {
      ...next,
      revision: state.revision + 1,
    };
    for (const listener of listeners) {
      listener();
    }
  }

  function allocateEntryId(): string {
    entrySequence += 1;
    return `hist_${entrySequence}`;
  }

  function allocateSnapshotId(): string {
    snapshotSequence += 1;
    return `snap_${snapshotSequence}`;
  }

  function appendEntryWithRingLimit(
    baseEntries: readonly HistoryEntry<TSnapshot>[],
    nextEntry: HistoryEntry<TSnapshot>,
  ): { entries: HistoryEntry<TSnapshot>[]; currentIndex: number } {
    const combined = [...baseEntries, nextEntry];
    const overflow = combined.length - maxEntries;
    const trimmed = overflow > 0 ? combined.slice(overflow) : combined;
    return {
      entries: trimmed,
      currentIndex: trimmed.length - 1,
    };
  }

  function pushEntry(input: PushHistoryEntryInput<TSnapshot>): HistoryEntry<TSnapshot> {
    const label = input.label.trim() || "操作を記録";
    const summary = input.summary?.trim() ?? "";
    const timestampMs = input.timestampMs ?? now();
    const origin: HistoryOriginKind = input.origin ?? "user";
    const coalesceKey = input.coalesceKey?.trim() || undefined;
    const windowMs = Math.max(0, Math.floor(input.coalesceWindowMs ?? defaultCoalesceWindowMs));
    const clonedPayload = cloneSnapshotPayload(input.snapshot);

    // Coalesce continuous edits (e.g., slider drags) only when at the tip of history
    const isAtTip = state.currentIndex >= 0 && state.currentIndex === state.entries.length - 1;
    if (coalesceKey && isAtTip) {
      const tip = state.entries[state.currentIndex];
      const elapsedMs = timestampMs - tip.timestampMs;
      if (
        tip.coalesceKey === coalesceKey &&
        tip.label === label &&
        tip.workspace === input.workspace &&
        tip.origin === origin &&
        elapsedMs >= 0 &&
        elapsedMs <= windowMs
      ) {
        const mergedEntry: HistoryEntry<TSnapshot> = {
          ...tip,
          timestampMs,
          summary,
          targetId: input.targetId ?? tip.targetId,
          coalescedCount: tip.coalescedCount + 1,
          snapshot: clonedPayload,
        };
        const nextEntries = state.entries.slice();
        nextEntries[state.currentIndex] = mergedEntry;
        commit({
          ...state,
          entries: nextEntries,
          activeSnapshotId: null,
        });
        return cloneEntry(mergedEntry);
      }
    }

    // Standard Photoshop behavior: pushing a new edit from the middle discards future redo entries
    const activeBranch =
      state.currentIndex >= 0 ? state.entries.slice(0, state.currentIndex + 1) : [];

    const createdEntry: HistoryEntry<TSnapshot> = {
      id: allocateEntryId(),
      label,
      workspace: input.workspace,
      timestampMs,
      summary,
      origin,
      targetId: input.targetId,
      coalesceKey,
      coalescedCount: 1,
      snapshot: clonedPayload,
    };

    const { entries: nextEntries, currentIndex: nextIndex } = appendEntryWithRingLimit(
      activeBranch,
      createdEntry,
    );

    commit({
      ...state,
      entries: nextEntries,
      currentIndex: nextIndex,
      activeSnapshotId: null,
    });

    return cloneEntry(createdEntry);
  }

  function canUndo(): boolean {
    return state.currentIndex > 0 && state.entries.length > 1;
  }

  function canRedo(): boolean {
    return state.currentIndex >= 0 && state.currentIndex < state.entries.length - 1;
  }

  function undo(): HistoryEntry<TSnapshot> | null {
    if (!canUndo()) {
      return null;
    }
    const nextIndex = state.currentIndex - 1;
    commit({
      ...state,
      currentIndex: nextIndex,
      activeSnapshotId: null,
    });
    return cloneEntry(state.entries[nextIndex]);
  }

  function redo(): HistoryEntry<TSnapshot> | null {
    if (!canRedo()) {
      return null;
    }
    const nextIndex = state.currentIndex + 1;
    commit({
      ...state,
      currentIndex: nextIndex,
      activeSnapshotId: null,
    });
    return cloneEntry(state.entries[nextIndex]);
  }

  function jumpToEntry(id: string): HistoryEntry<TSnapshot> | null {
    const targetIndex = state.entries.findIndex((entry) => entry.id === id);
    if (targetIndex < 0) {
      return null;
    }
    if (targetIndex !== state.currentIndex || state.activeSnapshotId !== null) {
      commit({
        ...state,
        currentIndex: targetIndex,
        activeSnapshotId: null,
      });
    }
    return cloneEntry(state.entries[targetIndex]);
  }

  function createNamedSnapshot(
    name: string,
    snapshotOptions: CreateNamedSnapshotOptions<TSnapshot> = {},
  ): NamedHistorySnapshot<TSnapshot> | null {
    const currentEntry =
      state.currentIndex >= 0 && state.currentIndex < state.entries.length
        ? state.entries[state.currentIndex]
        : null;

    const hasExplicitSnapshot = Object.hasOwn(snapshotOptions, "snapshot");
    if (!currentEntry && !hasExplicitSnapshot) {
      return null;
    }

    const payload = hasExplicitSnapshot
      ? (snapshotOptions.snapshot as TSnapshot)
      : (currentEntry as HistoryEntry<TSnapshot>).snapshot;

    const id = allocateSnapshotId();
    const resolvedName = name.trim() || `スナップショット ${snapshotSequence}`;
    const workspace: HistoryWorkspaceKind =
      snapshotOptions.workspace ?? currentEntry?.workspace ?? "photo";
    const summary =
      snapshotOptions.summary?.trim() ??
      currentEntry?.summary ??
      currentEntry?.label ??
      "現在の状態";
    const createdAtMs = snapshotOptions.timestampMs ?? now();

    const created: NamedHistorySnapshot<TSnapshot> = {
      id,
      name: resolvedName,
      workspace,
      createdAtMs,
      summary,
      sourceEntryId: currentEntry?.id ?? null,
      snapshot: cloneSnapshotPayload(payload),
    };

    commit({
      ...state,
      snapshots: [...state.snapshots, created],
      activeSnapshotId: created.id,
    });

    return cloneNamedSnapshot(created);
  }

  function restoreSnapshot(
    id: string,
    restoreOptions: RestoreSnapshotOptions = {},
  ): HistoryEntry<TSnapshot> | null {
    const target = state.snapshots.find((item) => item.id === id);
    if (!target) {
      return null;
    }

    const activeBranch =
      state.currentIndex >= 0 ? state.entries.slice(0, state.currentIndex + 1) : [];

    const restoredEntry: HistoryEntry<TSnapshot> = {
      id: allocateEntryId(),
      label: `スナップショット復元: ${target.name}`,
      workspace: target.workspace,
      timestampMs: restoreOptions.timestampMs ?? now(),
      summary: target.summary || target.name,
      origin: restoreOptions.origin ?? "user",
      targetId: target.id,
      coalescedCount: 1,
      snapshot: cloneSnapshotPayload(target.snapshot),
    };

    const { entries: nextEntries, currentIndex: nextIndex } = appendEntryWithRingLimit(
      activeBranch,
      restoredEntry,
    );

    commit({
      ...state,
      entries: nextEntries,
      currentIndex: nextIndex,
      activeSnapshotId: target.id,
    });

    return cloneEntry(restoredEntry);
  }

  function renameNamedSnapshot(id: string, name: string): NamedHistorySnapshot<TSnapshot> | null {
    const trimmed = name.trim();
    if (!trimmed) {
      return null;
    }
    const idx = state.snapshots.findIndex((item) => item.id === id);
    if (idx < 0) {
      return null;
    }
    const updated: NamedHistorySnapshot<TSnapshot> = {
      ...state.snapshots[idx],
      name: trimmed,
    };
    const nextSnapshots = state.snapshots.slice();
    nextSnapshots[idx] = updated;
    commit({
      ...state,
      snapshots: nextSnapshots,
    });
    return cloneNamedSnapshot(updated);
  }

  function deleteNamedSnapshot(id: string): boolean {
    const exists = state.snapshots.some((item) => item.id === id);
    if (!exists) {
      return false;
    }
    commit({
      ...state,
      snapshots: state.snapshots.filter((item) => item.id !== id),
      activeSnapshotId: state.activeSnapshotId === id ? null : state.activeSnapshotId,
    });
    return true;
  }

  function clearHistory(clearOptions: ClearHistoryOptions = {}): void {
    const keepSnapshots = clearOptions.keepSnapshots ?? true;
    commit({
      ...state,
      entries: [],
      currentIndex: -1,
      snapshots: keepSnapshots ? state.snapshots : [],
      activeSnapshotId: keepSnapshots ? state.activeSnapshotId : null,
    });
  }

  function reset(): void {
    entrySequence = 0;
    snapshotSequence = 0;
    commit({
      entries: [],
      currentIndex: -1,
      snapshots: [],
      activeSnapshotId: null,
      maxEntries,
      coalesceWindowMs: defaultCoalesceWindowMs,
    });
  }

  function getCurrentEntry(): HistoryEntry<TSnapshot> | null {
    if (state.currentIndex < 0 || state.currentIndex >= state.entries.length) {
      return null;
    }
    return cloneEntry(state.entries[state.currentIndex]);
  }

  function getCurrentSnapshot(): TSnapshot | null {
    const entry = getCurrentEntry();
    return entry ? entry.snapshot : null;
  }

  function getUndoStackSummary(): UndoStackSummary {
    return computeUndoStackSummary(state);
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  if (options.initialEntry) {
    pushEntry(options.initialEntry);
  }

  return {
    getState: () => state,
    getCurrentEntry,
    getCurrentSnapshot,
    pushEntry,
    undo,
    redo,
    jumpToEntry,
    createNamedSnapshot,
    restoreSnapshot,
    renameNamedSnapshot,
    deleteNamedSnapshot,
    canUndo,
    canRedo,
    getUndoStackSummary,
    clearHistory,
    reset,
    subscribe,
  };
}

export const unifiedHistoryStore: HistoryStore<unknown> = createHistoryStore();
