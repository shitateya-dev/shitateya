import { useSyncExternalStore } from "react";
import {
  type ClipAttributePayload,
  type ClipColorTagId,
  type GapCloseUndoSnapshot,
  isValidClipColorTagId,
  normalizeClipColorTagId,
} from "./clipAttributesTagsEngine";

export const CLIP_ATTRS_TAGS_STORAGE_KEY = "shitateya.timeline.clipAttrsTags.v1";

export type ClipColorFilterValue = ClipColorTagId | "all";

export interface CopiedClipAttributeSnapshot {
  readonly sourceTrackId: string;
  readonly sourceClipId: string;
  readonly sourceClipName: string;
  readonly copiedAtMs: number;
  readonly payload: ClipAttributePayload;
}

export interface ProjectClipAttributesTagsState {
  readonly clipTags: Readonly<Record<string, ClipColorTagId>>;
  readonly copiedAttributes: CopiedClipAttributeSnapshot | null;
  readonly activeColorFilter: ClipColorFilterValue;
  readonly lastGapCloseUndo: GapCloseUndoSnapshot | null;
}

export interface ClipAttributesTagsStoreSnapshot {
  readonly byProjectId: Readonly<Record<string, ProjectClipAttributesTagsState>>;
}

const DEFAULT_PROJECT_SCOPE = "default";

export const EMPTY_PROJECT_CLIP_ATTRS_TAGS_STATE: ProjectClipAttributesTagsState = Object.freeze({
  clipTags: Object.freeze({}),
  copiedAttributes: null,
  activeColorFilter: "all",
  lastGapCloseUndo: null,
});

export function normalizeProjectScopeId(projectId: string | null | undefined): string {
  return typeof projectId === "string" && projectId.trim().length > 0
    ? projectId.trim()
    : DEFAULT_PROJECT_SCOPE;
}

export function resolveClipAttrsTagsStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to sessionStorage
  }
  try {
    if (typeof globalThis.sessionStorage !== "undefined" && globalThis.sessionStorage) {
      return globalThis.sessionStorage;
    }
  } catch {
    // Restricted storage environment
  }
  return null;
}

function sanitizeColorFilter(value: unknown): ClipColorFilterValue {
  if (value === "all") return "all";
  return isValidClipColorTagId(value) ? value : "all";
}

function sanitizeClipTags(raw: unknown): Record<string, ClipColorTagId> {
  if (!raw || typeof raw !== "object") return {};
  const result: Record<string, ClipColorTagId> = {};
  for (const [clipId, tagVal] of Object.entries(raw as Record<string, unknown>)) {
    const cleanId = clipId.trim();
    if (!cleanId) continue;
    const normalized = normalizeClipColorTagId(tagVal);
    if (normalized !== "none") {
      result[cleanId] = normalized;
    }
  }
  return result;
}

function sanitizeCopiedSnapshot(raw: unknown): CopiedClipAttributeSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (
    typeof rec.sourceClipId !== "string" ||
    typeof rec.sourceClipName !== "string" ||
    !rec.payload ||
    typeof rec.payload !== "object"
  ) {
    return null;
  }
  return {
    sourceTrackId: typeof rec.sourceTrackId === "string" ? rec.sourceTrackId : "",
    sourceClipId: rec.sourceClipId,
    sourceClipName: rec.sourceClipName,
    copiedAtMs:
      typeof rec.copiedAtMs === "number" && Number.isFinite(rec.copiedAtMs)
        ? rec.copiedAtMs
        : Date.now(),
    payload: rec.payload as ClipAttributePayload,
  };
}

function sanitizeGapCloseUndo(raw: unknown): GapCloseUndoSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.trackId !== "string" || !Array.isArray(rec.originalPositions)) return null;
  const positions = rec.originalPositions
    .filter((entry): entry is Record<string, unknown> =>
      Boolean(entry && typeof entry === "object"),
    )
    .filter(
      (entry) =>
        typeof entry.trackId === "string" &&
        typeof entry.clipId === "string" &&
        typeof entry.startMs === "number" &&
        Number.isFinite(entry.startMs),
    )
    .map((entry) => ({
      trackId: entry.trackId as string,
      clipId: entry.clipId as string,
      clipName: typeof entry.clipName === "string" ? entry.clipName : (entry.clipId as string),
      startMs: Math.max(0, Math.round(entry.startMs as number)),
    }));
  if (positions.length === 0) return null;
  return {
    trackId: rec.trackId,
    trackName: typeof rec.trackName === "string" ? rec.trackName : rec.trackId,
    closedGapCount:
      typeof rec.closedGapCount === "number" && Number.isFinite(rec.closedGapCount)
        ? Math.max(1, Math.round(rec.closedGapCount))
        : 1,
    reclaimedMs:
      typeof rec.reclaimedMs === "number" && Number.isFinite(rec.reclaimedMs)
        ? Math.max(0, Math.round(rec.reclaimedMs))
        : 0,
    createdAtMs:
      typeof rec.createdAtMs === "number" && Number.isFinite(rec.createdAtMs)
        ? rec.createdAtMs
        : Date.now(),
    originalPositions: positions,
  };
}

function readPersistedState(): Record<string, ProjectClipAttributesTagsState> {
  const storage = resolveClipAttrsTagsStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(CLIP_ATTRS_TAGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const record = parsed as Record<string, unknown>;
    const rawByProject =
      record.byProjectId && typeof record.byProjectId === "object"
        ? (record.byProjectId as Record<string, unknown>)
        : {};
    const restored: Record<string, ProjectClipAttributesTagsState> = {};
    for (const [projectKey, entry] of Object.entries(rawByProject)) {
      const cleanProject = projectKey.trim();
      if (!cleanProject || !entry || typeof entry !== "object") continue;
      const entryRec = entry as Record<string, unknown>;
      restored[cleanProject] = {
        clipTags: sanitizeClipTags(entryRec.clipTags),
        copiedAttributes: sanitizeCopiedSnapshot(entryRec.copiedAttributes),
        activeColorFilter: sanitizeColorFilter(entryRec.activeColorFilter),
        lastGapCloseUndo: sanitizeGapCloseUndo(entryRec.lastGapCloseUndo),
      };
    }
    return restored;
  } catch {
    return {};
  }
}

function writePersistedState(snapshot: ClipAttributesTagsStoreSnapshot): void {
  const storage = resolveClipAttrsTagsStorage();
  if (!storage) return;
  try {
    storage.setItem(
      CLIP_ATTRS_TAGS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        byProjectId: snapshot.byProjectId,
      }),
    );
  } catch {
    // Ignore storage quota or private mode errors
  }
}

function clearPersistedState(): void {
  const storage = resolveClipAttrsTagsStorage();
  if (!storage) return;
  try {
    storage.removeItem(CLIP_ATTRS_TAGS_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

let currentSnapshot: ClipAttributesTagsStoreSnapshot = {
  byProjectId: readPersistedState(),
};

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitSnapshot(
  next: ClipAttributesTagsStoreSnapshot,
  persist = true,
): ClipAttributesTagsStoreSnapshot {
  if (next === currentSnapshot) return currentSnapshot;
  currentSnapshot = next;
  if (persist) {
    writePersistedState(currentSnapshot);
  }
  emitChange();
  return currentSnapshot;
}

export function getClipAttributesTagsStoreSnapshot(): ClipAttributesTagsStoreSnapshot {
  return currentSnapshot;
}

export function subscribeClipAttributesTagsStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useClipAttributesTagsStore(): ClipAttributesTagsStoreSnapshot {
  return useSyncExternalStore(
    subscribeClipAttributesTagsStore,
    getClipAttributesTagsStoreSnapshot,
    getClipAttributesTagsStoreSnapshot,
  );
}

export function resolveProjectClipAttributesTags(
  snapshot: ClipAttributesTagsStoreSnapshot,
  projectId: string | null | undefined,
): ProjectClipAttributesTagsState {
  const scope = normalizeProjectScopeId(projectId);
  return snapshot.byProjectId[scope] ?? EMPTY_PROJECT_CLIP_ATTRS_TAGS_STATE;
}

function mutateProjectState(
  projectId: string | null | undefined,
  updater: (current: ProjectClipAttributesTagsState) => ProjectClipAttributesTagsState,
): ProjectClipAttributesTagsState {
  const scope = normalizeProjectScopeId(projectId);
  const current = currentSnapshot.byProjectId[scope] ?? EMPTY_PROJECT_CLIP_ATTRS_TAGS_STATE;
  const next = updater(current);
  if (next === current) return current;
  commitSnapshot({
    byProjectId: {
      ...currentSnapshot.byProjectId,
      [scope]: next,
    },
  });
  return next;
}

export const clipAttributesTagsActions = {
  getProjectState(projectId: string | null | undefined): ProjectClipAttributesTagsState {
    return resolveProjectClipAttributesTags(currentSnapshot, projectId);
  },

  setClipTag(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    tagId: ClipColorTagId,
  ): ProjectClipAttributesTagsState {
    const cleanClip = typeof clipId === "string" ? clipId.trim() : "";
    if (!cleanClip) {
      return resolveProjectClipAttributesTags(currentSnapshot, projectId);
    }
    const normalized = normalizeClipColorTagId(tagId);
    return mutateProjectState(projectId, (current) => {
      const prev = current.clipTags[cleanClip] ?? "none";
      if (prev === normalized) return current;
      const nextTags = { ...current.clipTags };
      if (normalized === "none") {
        delete nextTags[cleanClip];
      } else {
        nextTags[cleanClip] = normalized;
      }
      return {
        ...current,
        clipTags: nextTags,
      };
    });
  },

  bulkSetClipTags(
    projectId: string | null | undefined,
    clipIds: readonly string[],
    tagId: ClipColorTagId,
  ): ProjectClipAttributesTagsState {
    const normalized = normalizeClipColorTagId(tagId);
    const cleaned = clipIds
      .map((id) => (typeof id === "string" ? id.trim() : ""))
      .filter((id) => id.length > 0);
    if (cleaned.length === 0) {
      return resolveProjectClipAttributesTags(currentSnapshot, projectId);
    }
    return mutateProjectState(projectId, (current) => {
      let changed = false;
      const nextTags = { ...current.clipTags };
      for (const clipId of cleaned) {
        const prev = nextTags[clipId] ?? "none";
        if (prev === normalized) continue;
        changed = true;
        if (normalized === "none") {
          delete nextTags[clipId];
        } else {
          nextTags[clipId] = normalized;
        }
      }
      if (!changed) return current;
      return {
        ...current,
        clipTags: nextTags,
      };
    });
  },

  copyAttributesFromClip(
    projectId: string | null | undefined,
    snapshot: CopiedClipAttributeSnapshot,
  ): ProjectClipAttributesTagsState {
    return mutateProjectState(projectId, (current) => ({
      ...current,
      copiedAttributes: snapshot,
    }));
  },

  clearCopiedAttributes(projectId: string | null | undefined): ProjectClipAttributesTagsState {
    return mutateProjectState(projectId, (current) => {
      if (current.copiedAttributes === null) return current;
      return {
        ...current,
        copiedAttributes: null,
      };
    });
  },

  setActiveColorFilter(
    projectId: string | null | undefined,
    filter: ClipColorFilterValue,
  ): ProjectClipAttributesTagsState {
    const sanitized = sanitizeColorFilter(filter);
    return mutateProjectState(projectId, (current) => {
      if (current.activeColorFilter === sanitized) return current;
      return {
        ...current,
        activeColorFilter: sanitized,
      };
    });
  },

  recordGapCloseUndo(
    projectId: string | null | undefined,
    undoSnapshot: GapCloseUndoSnapshot,
  ): ProjectClipAttributesTagsState {
    return mutateProjectState(projectId, (current) => ({
      ...current,
      lastGapCloseUndo: undoSnapshot,
    }));
  },

  clearGapCloseUndo(projectId: string | null | undefined): ProjectClipAttributesTagsState {
    return mutateProjectState(projectId, (current) => {
      if (current.lastGapCloseUndo === null) return current;
      return {
        ...current,
        lastGapCloseUndo: null,
      };
    });
  },

  hydrateFromStorage(): ClipAttributesTagsStoreSnapshot {
    const restored = readPersistedState();
    return commitSnapshot({ byProjectId: restored }, false);
  },

  resetAll(options?: { clearStorage?: boolean }): void {
    if (options?.clearStorage !== false) {
      clearPersistedState();
    }
    commitSnapshot({ byProjectId: {} }, false);
  },
};
