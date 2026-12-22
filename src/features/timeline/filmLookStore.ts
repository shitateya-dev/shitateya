import { useSyncExternalStore } from "react";
import {
  buildFilmLookPresetSpec,
  DEFAULT_FILM_LOOK_SPEC,
  type FilmLookPresetId,
  type FilmLookSpec,
  hasActiveFilmLookEffect,
  normalizeFilmLookSpec,
} from "./filmLookEngine";

export const FILM_LOOK_STORAGE_KEY = "shitateya.timeline.filmLook.v1";

export interface FilmLookStoreSnapshot {
  readonly specsByKey: Readonly<Record<string, FilmLookSpec>>;
}

const DEFAULT_PROJECT_SCOPE = "default";

/**
 * Frozen module-level default spec so `resolveClipFilmLook` stays
 * referentially stable across renders when no custom film look is persisted yet.
 */
export const DEFAULT_FILM_LOOK: FilmLookSpec = DEFAULT_FILM_LOOK_SPEC;

export function buildFilmLookKey(
  projectId: string | null | undefined,
  clipId: string | null | undefined,
): string | null {
  const cleanClip = typeof clipId === "string" ? clipId.trim() : "";
  if (!cleanClip) return null;
  const cleanProject =
    typeof projectId === "string" && projectId.trim().length > 0
      ? projectId.trim()
      : DEFAULT_PROJECT_SCOPE;
  return `${cleanProject}::${cleanClip}`;
}

export function resolveFilmLookStorage(): Storage | null {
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
    // Ignore restricted environments
  }
  return null;
}

function readPersistedFilmLooks(): Record<string, FilmLookSpec> {
  const storage = resolveFilmLookStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(FILM_LOOK_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const record = parsed as Record<string, unknown>;
    const rawMap =
      record.specsByKey && typeof record.specsByKey === "object"
        ? (record.specsByKey as Record<string, unknown>)
        : record;
    const restored: Record<string, FilmLookSpec> = {};
    for (const [key, entry] of Object.entries(rawMap)) {
      if (!key?.includes("::")) continue;
      restored[key] = normalizeFilmLookSpec(entry);
    }
    return restored;
  } catch {
    return {};
  }
}

function writePersistedFilmLooks(snapshot: FilmLookStoreSnapshot): void {
  const storage = resolveFilmLookStorage();
  if (!storage) return;
  try {
    storage.setItem(
      FILM_LOOK_STORAGE_KEY,
      JSON.stringify({ version: 1, specsByKey: snapshot.specsByKey }),
    );
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function clearPersistedFilmLooks(): void {
  const storage = resolveFilmLookStorage();
  if (!storage) return;
  try {
    storage.removeItem(FILM_LOOK_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

let currentSnapshot: FilmLookStoreSnapshot = {
  specsByKey: readPersistedFilmLooks(),
};

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitSnapshot(next: FilmLookStoreSnapshot, persist = true): FilmLookStoreSnapshot {
  if (next === currentSnapshot) return currentSnapshot;
  currentSnapshot = next;
  if (persist) {
    writePersistedFilmLooks(currentSnapshot);
  }
  emitChange();
  return currentSnapshot;
}

export function getFilmLookStoreSnapshot(): FilmLookStoreSnapshot {
  return currentSnapshot;
}

export function subscribeFilmLookStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFilmLookStore(): FilmLookStoreSnapshot {
  return useSyncExternalStore(
    subscribeFilmLookStore,
    getFilmLookStoreSnapshot,
    getFilmLookStoreSnapshot,
  );
}

export function resolveClipFilmLook(
  snapshot: FilmLookStoreSnapshot,
  projectId: string | null | undefined,
  clipId: string | null | undefined,
): FilmLookSpec {
  const key = buildFilmLookKey(projectId, clipId);
  if (!key) return DEFAULT_FILM_LOOK;
  return snapshot.specsByKey[key] ?? DEFAULT_FILM_LOOK;
}

export function resolveActiveFilmLookForFrame(
  snapshot: FilmLookStoreSnapshot,
  projectId: string | null | undefined,
  activeClips: readonly { readonly id: string }[],
  selectedClipId: string | null,
): FilmLookSpec | null {
  if (activeClips.length === 0) return null;
  if (selectedClipId && activeClips.some((clip) => clip.id === selectedClipId)) {
    const selectedSpec = resolveClipFilmLook(snapshot, projectId, selectedClipId);
    if (hasActiveFilmLookEffect(selectedSpec)) return selectedSpec;
  }
  for (let i = activeClips.length - 1; i >= 0; i -= 1) {
    const spec = resolveClipFilmLook(snapshot, projectId, activeClips[i].id);
    if (hasActiveFilmLookEffect(spec)) return spec;
  }
  return null;
}

function mutateClipFilmLook(
  projectId: string | null | undefined,
  clipId: string | null | undefined,
  updater: (current: FilmLookSpec) => FilmLookSpec,
): FilmLookSpec {
  const key = buildFilmLookKey(projectId, clipId);
  if (!key) return DEFAULT_FILM_LOOK;
  const current = currentSnapshot.specsByKey[key] ?? DEFAULT_FILM_LOOK;
  const next = normalizeFilmLookSpec(updater(current));
  commitSnapshot({
    specsByKey: {
      ...currentSnapshot.specsByKey,
      [key]: next,
    },
  });
  return next;
}

export const filmLookActions = {
  getClipFilmLook(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
  ): FilmLookSpec {
    return resolveClipFilmLook(currentSnapshot, projectId, clipId);
  },

  setClipFilmLook(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    spec: FilmLookSpec,
  ): FilmLookSpec {
    return mutateClipFilmLook(projectId, clipId, () => spec);
  },

  patchClipFilmLook(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    patch: Partial<FilmLookSpec>,
    options?: { autoEnable?: boolean },
  ): FilmLookSpec {
    return mutateClipFilmLook(projectId, clipId, (current) => ({
      ...current,
      ...patch,
      enabled:
        patch.enabled !== undefined
          ? patch.enabled
          : options?.autoEnable === false
            ? current.enabled
            : true,
    }));
  },

  applyPreset(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    presetId: FilmLookPresetId,
  ): FilmLookSpec {
    return mutateClipFilmLook(projectId, clipId, () => buildFilmLookPresetSpec(presetId));
  },

  setEnabled(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    enabled: boolean,
  ): FilmLookSpec {
    return mutateClipFilmLook(projectId, clipId, (current) => ({
      ...current,
      enabled,
    }));
  },

  resetClipFilmLook(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
  ): FilmLookSpec {
    const key = buildFilmLookKey(projectId, clipId);
    if (!key) return DEFAULT_FILM_LOOK;
    if (!Object.hasOwn(currentSnapshot.specsByKey, key)) {
      return DEFAULT_FILM_LOOK;
    }
    const nextMap = { ...currentSnapshot.specsByKey };
    delete nextMap[key];
    commitSnapshot({ specsByKey: nextMap });
    return DEFAULT_FILM_LOOK;
  },

  hydrateFromStorage(): FilmLookStoreSnapshot {
    const restored = readPersistedFilmLooks();
    return commitSnapshot({ specsByKey: restored }, false);
  },

  resetAll(options?: { clearStorage?: boolean }): void {
    if (options?.clearStorage !== false) {
      clearPersistedFilmLooks();
    }
    commitSnapshot({ specsByKey: {} }, false);
  },
};
