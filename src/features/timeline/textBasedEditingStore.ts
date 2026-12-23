import { useSyncExternalStore } from "react";
import type { TimelineSnapshotDto_Serialize } from "../../generated/bindings";
import {
  clampLongPauseThresholdMs,
  DEFAULT_LONG_PAUSE_MS,
  normalizeFillerWord,
} from "./textBasedEditingEngine";

// ---------------------------------------------------------------------------
// Text-Based Editing Project Store (Issue #1231)
// Per-project custom filler dictionary, long-pause threshold, draft cuts &
// reorder state, dedicated Undo/Redo stack with revision conflict detection,
// and verified localStorage persistence with rollback on failure.
// ---------------------------------------------------------------------------

export const TEXT_BASED_EDITING_STORAGE_KEY = "shitateya:text-based-editing:v1";
const DEFAULT_PROJECT_KEY = "__default__";
const MAX_HISTORY_ENTRIES = 20;

export interface AppliedTextEditHistoryEntry {
  readonly beforeSnapshot: TimelineSnapshotDto_Serialize;
  readonly afterSnapshot: TimelineSnapshotDto_Serialize;
  readonly appliedRevision: number;
  readonly summaryLabel: string;
  readonly savedMs: number;
  readonly cutBlockIds: readonly string[];
  readonly speechOrderIds: readonly string[];
}

export interface ProjectTextBasedEditingState {
  readonly customFillers: readonly string[];
  readonly longPauseThresholdMs: number;
  readonly cutBlockIds: readonly string[];
  readonly speechOrderIds: readonly string[];
  readonly excludedTrackIds: readonly string[];
  readonly syncSubtitles: boolean;
  readonly undoStack: readonly AppliedTextEditHistoryEntry[];
  readonly redoStack: readonly AppliedTextEditHistoryEntry[];
}

export interface TextBasedEditingStoreSnapshot {
  readonly byProjectId: Readonly<Record<string, ProjectTextBasedEditingState>>;
  readonly lastStorageError: string | null;
}

interface PersistedProjectSettings {
  customFillers: string[];
  longPauseThresholdMs: number;
  cutBlockIds: string[];
  speechOrderIds: string[];
  excludedTrackIds: string[];
  syncSubtitles: boolean;
}

export const EMPTY_PROJECT_TEXT_EDIT_STATE: ProjectTextBasedEditingState = Object.freeze({
  customFillers: Object.freeze([]),
  longPauseThresholdMs: DEFAULT_LONG_PAUSE_MS,
  cutBlockIds: Object.freeze([]),
  speechOrderIds: Object.freeze([]),
  excludedTrackIds: Object.freeze([]),
  syncSubtitles: true,
  undoStack: Object.freeze([]),
  redoStack: Object.freeze([]),
});

function resolveProjectKey(projectId: string | null | undefined): string {
  const trimmed = projectId?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_PROJECT_KEY;
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function getBrowserStorage(override?: Storage | null): Storage | null {
  if (override !== undefined) return override;
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
      return null;
    }
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function sanitizeStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function sanitizePersistedState(raw: unknown): Record<string, ProjectTextBasedEditingState> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const root = raw as Record<string, unknown>;
  const rawProjects = root.byProjectId;
  if (!rawProjects || typeof rawProjects !== "object" || Array.isArray(rawProjects)) return {};

  const out: Record<string, ProjectTextBasedEditingState> = {};
  for (const [key, entryRaw] of Object.entries(rawProjects as Record<string, unknown>)) {
    if (!key || key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (!entryRaw || typeof entryRaw !== "object" || Array.isArray(entryRaw)) continue;
    const entry = entryRaw as Record<string, unknown>;
    out[key] = {
      customFillers: sanitizeStringList(entry.customFillers),
      longPauseThresholdMs: clampLongPauseThresholdMs(
        typeof entry.longPauseThresholdMs === "number"
          ? entry.longPauseThresholdMs
          : DEFAULT_LONG_PAUSE_MS,
      ),
      cutBlockIds: sanitizeStringList(entry.cutBlockIds),
      speechOrderIds: sanitizeStringList(entry.speechOrderIds),
      excludedTrackIds: sanitizeStringList(entry.excludedTrackIds),
      syncSubtitles: typeof entry.syncSubtitles === "boolean" ? entry.syncSubtitles : true,
      undoStack: [],
      redoStack: [],
    };
  }
  return out;
}

function serializeForStorage(snapshot: TextBasedEditingStoreSnapshot): string {
  const persistedProjects: Record<string, PersistedProjectSettings> = {};
  for (const [key, state] of Object.entries(snapshot.byProjectId)) {
    persistedProjects[key] = {
      customFillers: [...state.customFillers],
      longPauseThresholdMs: state.longPauseThresholdMs,
      cutBlockIds: [...state.cutBlockIds],
      speechOrderIds: [...state.speechOrderIds],
      excludedTrackIds: [...state.excludedTrackIds],
      syncSubtitles: state.syncSubtitles,
    };
  }
  return JSON.stringify({ byProjectId: persistedProjects });
}

function readPersistedSnapshot(storageOverride?: Storage | null): TextBasedEditingStoreSnapshot {
  const storage = getBrowserStorage(storageOverride);
  if (!storage) return { byProjectId: {}, lastStorageError: null };
  try {
    const raw = storage.getItem(TEXT_BASED_EDITING_STORAGE_KEY);
    if (!raw) return { byProjectId: {}, lastStorageError: null };
    return {
      byProjectId: sanitizePersistedState(JSON.parse(raw)),
      lastStorageError: null,
    };
  } catch {
    return {
      byProjectId: {},
      lastStorageError: "保存済みのテキスト編集設定を読み込めなかったため既定値で初期化しました。",
    };
  }
}

let storeSnapshot: TextBasedEditingStoreSnapshot = readPersistedSnapshot();
const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Commits snapshot to memory and verifies localStorage read-back.
 * If persistence or read-back fails, rolls back memory state cleanly and records the error.
 */
function commitWithVerifiedPersistence(
  nextByProjectId: Record<string, ProjectTextBasedEditingState>,
  options: { readonly persist: boolean; readonly storage?: Storage | null },
): { readonly ok: boolean; readonly error: string | null } {
  const prevSnapshot = storeSnapshot;
  const candidate: TextBasedEditingStoreSnapshot = {
    byProjectId: nextByProjectId,
    lastStorageError: null,
  };

  if (options.persist) {
    const storage = getBrowserStorage(options.storage);
    if (storage) {
      const encoded = serializeForStorage(candidate);
      const prevEncoded = serializeForStorage(prevSnapshot);
      const hadPrevEntry = Object.keys(prevSnapshot.byProjectId).length > 0;
      try {
        storage.setItem(TEXT_BASED_EDITING_STORAGE_KEY, encoded);
        const readBack = storage.getItem(TEXT_BASED_EDITING_STORAGE_KEY);
        if (readBack !== encoded) {
          try {
            if (!hadPrevEntry) storage.removeItem(TEXT_BASED_EDITING_STORAGE_KEY);
            else storage.setItem(TEXT_BASED_EDITING_STORAGE_KEY, prevEncoded);
          } catch {
            // Ignore rollback write failure; memory snapshot is already rolled back
          }
          storeSnapshot = {
            ...prevSnapshot,
            lastStorageError: "設定の保存検証（読み戻し）に失敗したため変更を巻き戻しました。",
          };
          emitChange();
          return { ok: false, error: storeSnapshot.lastStorageError };
        }
      } catch {
        storeSnapshot = {
          ...prevSnapshot,
          lastStorageError:
            "ブラウザ保存容量の制限等により設定を保存できなかったため巻き戻しました。",
        };
        emitChange();
        return { ok: false, error: storeSnapshot.lastStorageError };
      }
    }
  }

  storeSnapshot = candidate;
  emitChange();
  return { ok: true, error: null };
}

function updateProject(
  projectId: string | null | undefined,
  updater: (current: ProjectTextBasedEditingState) => ProjectTextBasedEditingState,
  options: { readonly persist?: boolean; readonly storage?: Storage | null } = {},
): { readonly ok: boolean; readonly error: string | null } {
  const key = resolveProjectKey(projectId);
  const current = storeSnapshot.byProjectId[key] ?? EMPTY_PROJECT_TEXT_EDIT_STATE;
  const nextEntry = updater(current);
  return commitWithVerifiedPersistence(
    {
      ...storeSnapshot.byProjectId,
      [key]: nextEntry,
    },
    { persist: options.persist ?? true, storage: options.storage },
  );
}

export function getTextBasedEditingStoreSnapshot(): TextBasedEditingStoreSnapshot {
  return storeSnapshot;
}

export function subscribeTextBasedEditingStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTextBasedEditingStore(): TextBasedEditingStoreSnapshot {
  return useSyncExternalStore(
    subscribeTextBasedEditingStore,
    getTextBasedEditingStoreSnapshot,
    getTextBasedEditingStoreSnapshot,
  );
}

export function resolveProjectTextEditState(
  snapshot: TextBasedEditingStoreSnapshot,
  projectId: string | null | undefined,
): ProjectTextBasedEditingState {
  const key = resolveProjectKey(projectId);
  if (!Object.hasOwn(snapshot.byProjectId, key)) {
    return EMPTY_PROJECT_TEXT_EDIT_STATE;
  }
  return snapshot.byProjectId[key];
}

export const textBasedEditingActions = {
  addCustomFiller(
    projectId: string | null | undefined,
    rawWord: string,
    storage?: Storage | null,
  ): { readonly ok: boolean; readonly error: string | null } {
    const clean = normalizeFillerWord(rawWord);
    if (!clean) return { ok: false, error: "追加する言い淀み語句を入力してください。" };
    if (clean.length > 32) {
      return { ok: false, error: "言い淀み語句は 32 文字以内で入力してください。" };
    }
    return updateProject(
      projectId,
      (curr) => {
        if (curr.customFillers.some((f) => f.toLowerCase() === clean.toLowerCase())) {
          return curr;
        }
        return {
          ...curr,
          customFillers: [...curr.customFillers, clean],
        };
      },
      { storage },
    );
  },

  removeCustomFiller(
    projectId: string | null | undefined,
    word: string,
    storage?: Storage | null,
  ): { readonly ok: boolean; readonly error: string | null } {
    return updateProject(
      projectId,
      (curr) => ({
        ...curr,
        customFillers: curr.customFillers.filter((f) => f !== word),
      }),
      { storage },
    );
  },

  setLongPauseThresholdMs(
    projectId: string | null | undefined,
    ms: number,
    storage?: Storage | null,
  ): { readonly ok: boolean; readonly error: string | null } {
    const clamped = clampLongPauseThresholdMs(ms);
    return updateProject(
      projectId,
      (curr) => ({
        ...curr,
        longPauseThresholdMs: clamped,
      }),
      { storage },
    );
  },

  setCutBlockIds(
    projectId: string | null | undefined,
    cutBlockIds: readonly string[],
    storage?: Storage | null,
  ): { readonly ok: boolean; readonly error: string | null } {
    const unique = Array.from(new Set(cutBlockIds.filter((id) => id.trim().length > 0)));
    return updateProject(
      projectId,
      (curr) => ({
        ...curr,
        cutBlockIds: unique,
      }),
      { storage },
    );
  },

  addCutBlockIds(
    projectId: string | null | undefined,
    blockIds: readonly string[],
    storage?: Storage | null,
  ): { readonly ok: boolean; readonly error: string | null; readonly addedCount: number } {
    let addedCount = 0;
    const res = updateProject(
      projectId,
      (curr) => {
        const next = new Set(curr.cutBlockIds);
        for (const id of blockIds) {
          const clean = id.trim();
          if (clean && !next.has(clean)) {
            next.add(clean);
            addedCount += 1;
          }
        }
        if (addedCount === 0) return curr;
        return {
          ...curr,
          cutBlockIds: Array.from(next),
        };
      },
      { storage },
    );
    return { ...res, addedCount: res.ok ? addedCount : 0 };
  },

  toggleCutBlock(
    projectId: string | null | undefined,
    blockId: string,
    storage?: Storage | null,
  ): { readonly ok: boolean; readonly error: string | null } {
    return updateProject(
      projectId,
      (curr) => {
        const set = new Set(curr.cutBlockIds);
        if (set.has(blockId)) set.delete(blockId);
        else set.add(blockId);
        return {
          ...curr,
          cutBlockIds: Array.from(set),
        };
      },
      { storage },
    );
  },

  setSpeechOrderIds(
    projectId: string | null | undefined,
    speechOrderIds: readonly string[],
    storage?: Storage | null,
  ): { readonly ok: boolean; readonly error: string | null } {
    const unique = Array.from(new Set(speechOrderIds.filter((id) => id.trim().length > 0)));
    return updateProject(
      projectId,
      (curr) => ({
        ...curr,
        speechOrderIds: unique,
      }),
      { storage },
    );
  },

  toggleExcludedTrack(
    projectId: string | null | undefined,
    trackId: string,
    storage?: Storage | null,
  ): { readonly ok: boolean; readonly error: string | null } {
    return updateProject(
      projectId,
      (curr) => {
        const set = new Set(curr.excludedTrackIds);
        if (set.has(trackId)) set.delete(trackId);
        else set.add(trackId);
        return {
          ...curr,
          excludedTrackIds: Array.from(set),
        };
      },
      { storage },
    );
  },

  setSyncSubtitles(
    projectId: string | null | undefined,
    syncSubtitles: boolean,
    storage?: Storage | null,
  ): { readonly ok: boolean; readonly error: string | null } {
    return updateProject(
      projectId,
      (curr) => ({
        ...curr,
        syncSubtitles,
      }),
      { storage },
    );
  },

  clearDraftSelections(
    projectId: string | null | undefined,
    storage?: Storage | null,
  ): { readonly ok: boolean; readonly error: string | null } {
    return updateProject(
      projectId,
      (curr) => ({
        ...curr,
        cutBlockIds: [],
        speechOrderIds: [],
      }),
      { storage },
    );
  },

  clearStorageError(): void {
    if (storeSnapshot.lastStorageError === null) return;
    storeSnapshot = { ...storeSnapshot, lastStorageError: null };
    emitChange();
  },

  applyImportedPlan(
    projectId: string | null | undefined,
    imported: {
      readonly longPauseThresholdMs: number;
      readonly cutBlockIds: readonly string[];
      readonly speechOrderIds: readonly string[];
      readonly excludedTrackIds: readonly string[];
      readonly syncSubtitles: boolean;
    },
    storage?: Storage | null,
  ): { readonly ok: boolean; readonly error: string | null } {
    const cleanIds = (ids: readonly string[]) =>
      Array.from(new Set(ids.filter((id) => id.trim().length > 0)));
    return updateProject(
      projectId,
      (curr) => ({
        ...curr,
        longPauseThresholdMs: clampLongPauseThresholdMs(imported.longPauseThresholdMs),
        cutBlockIds: cleanIds(imported.cutBlockIds),
        speechOrderIds: cleanIds(imported.speechOrderIds),
        excludedTrackIds: cleanIds(imported.excludedTrackIds),
        syncSubtitles: imported.syncSubtitles,
      }),
      { storage },
    );
  },

  recordAppliedEdit(
    projectId: string | null | undefined,
    entry: AppliedTextEditHistoryEntry,
    storage?: Storage | null,
  ): { readonly ok: boolean; readonly error: string | null } {
    const clonedEntry: AppliedTextEditHistoryEntry = {
      beforeSnapshot: deepClone(entry.beforeSnapshot),
      afterSnapshot: deepClone(entry.afterSnapshot),
      appliedRevision: entry.appliedRevision,
      summaryLabel: entry.summaryLabel,
      savedMs: entry.savedMs,
      cutBlockIds: [...entry.cutBlockIds],
      speechOrderIds: [...entry.speechOrderIds],
    };
    const key = resolveProjectKey(projectId);
    const current = Object.hasOwn(storeSnapshot.byProjectId, key)
      ? storeSnapshot.byProjectId[key]
      : EMPTY_PROJECT_TEXT_EDIT_STATE;

    // Always commit undo/redo history in memory so an already-applied timeline edit remains
    // undoable even if localStorage fails or rejects the draft-clear write.
    const nextEntry: ProjectTextBasedEditingState = {
      ...current,
      cutBlockIds: [],
      speechOrderIds: [],
      undoStack: [...current.undoStack, clonedEntry].slice(-MAX_HISTORY_ENTRIES),
      redoStack: [],
    };
    const nextByProjectId = {
      ...storeSnapshot.byProjectId,
      [key]: nextEntry,
    };

    const browserStorage = getBrowserStorage(storage);
    let storageError: string | null = null;
    if (browserStorage) {
      const encoded = serializeForStorage({ byProjectId: nextByProjectId, lastStorageError: null });
      const prevEncoded = serializeForStorage(storeSnapshot);
      const hadPrev = Object.keys(storeSnapshot.byProjectId).length > 0;
      try {
        browserStorage.setItem(TEXT_BASED_EDITING_STORAGE_KEY, encoded);
        const readBack = browserStorage.getItem(TEXT_BASED_EDITING_STORAGE_KEY);
        if (readBack !== encoded) {
          try {
            if (!hadPrev) browserStorage.removeItem(TEXT_BASED_EDITING_STORAGE_KEY);
            else browserStorage.setItem(TEXT_BASED_EDITING_STORAGE_KEY, prevEncoded);
          } catch {
            // Keep undo history in memory regardless
          }
          storageError =
            "下書きリセットの保存検証に失敗しました（適用済み履歴はメモリに保持されています）。";
        }
      } catch {
        storageError =
          "ブラウザ保存容量の制限により下書きリセットを保存できませんでした（適用済み履歴はメモリに保持されています）。";
      }
    }

    storeSnapshot = {
      byProjectId: nextByProjectId,
      lastStorageError: storageError,
    };
    emitChange();
    return { ok: storageError === null, error: storageError };
  },

  peekUndo(
    projectId: string | null | undefined,
    currentRevision: number,
  ):
    | { readonly ok: true; readonly entry: AppliedTextEditHistoryEntry }
    | { readonly ok: false; readonly error: string } {
    const state = resolveProjectTextEditState(storeSnapshot, projectId);
    const top = state.undoStack[state.undoStack.length - 1];
    if (!top) {
      return { ok: false, error: "取り消せるテキスト編集履歴がありません。" };
    }
    if (currentRevision !== top.appliedRevision) {
      return {
        ok: false,
        error: `適用後に別のタイムライン編集（rev.${top.appliedRevision} → rev.${currentRevision}）が行われたため、上書き防止のため取り消しを中止しました。`,
      };
    }
    return { ok: true, entry: top };
  },

  commitUndo(projectId: string | null | undefined, newRevision: number): void {
    updateProject(
      projectId,
      (curr) => {
        const top = curr.undoStack[curr.undoStack.length - 1];
        if (!top) return curr;
        const moved: AppliedTextEditHistoryEntry = {
          ...top,
          beforeSnapshot: { ...top.beforeSnapshot, revision: newRevision },
        };
        const remainingUndo = curr.undoStack
          .slice(0, -1)
          .map((entry, idx, arr) =>
            idx === arr.length - 1 ? { ...entry, appliedRevision: newRevision } : entry,
          );
        return {
          ...curr,
          undoStack: remainingUndo,
          redoStack: [...curr.redoStack, moved].slice(-MAX_HISTORY_ENTRIES),
        };
      },
      { persist: false },
    );
  },

  peekRedo(
    projectId: string | null | undefined,
    currentRevision: number,
  ):
    | { readonly ok: true; readonly entry: AppliedTextEditHistoryEntry }
    | { readonly ok: false; readonly error: string } {
    const state = resolveProjectTextEditState(storeSnapshot, projectId);
    const top = state.redoStack[state.redoStack.length - 1];
    if (!top) {
      return { ok: false, error: "やり直せるテキスト編集履歴がありません。" };
    }
    if (currentRevision !== top.beforeSnapshot.revision) {
      return {
        ok: false,
        error: `やり直し前に別のタイムライン編集（rev.${top.beforeSnapshot.revision} → rev.${currentRevision}）が行われたため、上書き防止のためやり直しを中止しました。`,
      };
    }
    return { ok: true, entry: top };
  },

  commitRedo(projectId: string | null | undefined, newRevision: number): void {
    updateProject(
      projectId,
      (curr) => {
        const top = curr.redoStack[curr.redoStack.length - 1];
        if (!top) return curr;
        const moved: AppliedTextEditHistoryEntry = {
          ...top,
          appliedRevision: newRevision,
        };
        const remainingRedo = curr.redoStack.slice(0, -1).map((entry, idx, arr) =>
          idx === arr.length - 1
            ? {
                ...entry,
                beforeSnapshot: { ...entry.beforeSnapshot, revision: newRevision },
              }
            : entry,
        );
        return {
          ...curr,
          redoStack: remainingRedo,
          undoStack: [...curr.undoStack, moved].slice(-MAX_HISTORY_ENTRIES),
        };
      },
      { persist: false },
    );
  },

  popUndo(
    projectId: string | null | undefined,
    currentRevision: number,
  ):
    | { readonly ok: true; readonly entry: AppliedTextEditHistoryEntry }
    | { readonly ok: false; readonly error: string } {
    const checked = textBasedEditingActions.peekUndo(projectId, currentRevision);
    if (!checked.ok) return checked;
    textBasedEditingActions.commitUndo(projectId, checked.entry.beforeSnapshot.revision);
    return checked;
  },

  popRedo(
    projectId: string | null | undefined,
    currentRevision: number,
  ):
    | { readonly ok: true; readonly entry: AppliedTextEditHistoryEntry }
    | { readonly ok: false; readonly error: string } {
    const checked = textBasedEditingActions.peekRedo(projectId, currentRevision);
    if (!checked.ok) return checked;
    textBasedEditingActions.commitRedo(projectId, checked.entry.appliedRevision);
    return checked;
  },

  updateUndoRevisionAfterRestore(
    projectId: string | null | undefined,
    kind: "undo" | "redo",
    newRevision: number,
  ): void {
    updateProject(
      projectId,
      (curr) => {
        if (kind === "undo" && curr.redoStack.length > 0) {
          const last = curr.redoStack[curr.redoStack.length - 1];
          return {
            ...curr,
            redoStack: [
              ...curr.redoStack.slice(0, -1),
              {
                ...last,
                beforeSnapshot: { ...last.beforeSnapshot, revision: newRevision },
              },
            ],
          };
        }
        if (kind === "redo" && curr.undoStack.length > 0) {
          const last = curr.undoStack[curr.undoStack.length - 1];
          return {
            ...curr,
            undoStack: [
              ...curr.undoStack.slice(0, -1),
              {
                ...last,
                appliedRevision: newRevision,
              },
            ],
          };
        }
        return curr;
      },
      { persist: false },
    );
  },

  hydrateFromStorage(storage?: Storage | null): TextBasedEditingStoreSnapshot {
    storeSnapshot = readPersistedSnapshot(storage);
    emitChange();
    return storeSnapshot;
  },

  resetAll(options?: { readonly clearStorage?: boolean; readonly storage?: Storage | null }): void {
    storeSnapshot = { byProjectId: {}, lastStorageError: null };
    if (options?.clearStorage) {
      const storage = getBrowserStorage(options.storage);
      try {
        storage?.removeItem(TEXT_BASED_EDITING_STORAGE_KEY);
      } catch {
        // Ignore storage errors on reset
      }
    }
    emitChange();
  },
};
