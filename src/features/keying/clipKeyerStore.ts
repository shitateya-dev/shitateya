import { useSyncExternalStore } from "react";
import { type KeyerConfig, normalizeKeyerConfig } from "./keyerMath";

export const CLIP_KEYER_STORAGE_KEY = "shitateya.timeline.clipKeyer.v1";

export interface ClipKeyerStoreSnapshot {
  readonly configsByKey: Readonly<Record<string, KeyerConfig>>;
}

const DEFAULT_PROJECT_SCOPE = "default";

export function buildClipKeyerKey(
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

function resolveKeyerStorage(): Storage | null {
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

function readPersistedClipKeyers(): Record<string, KeyerConfig> {
  const storage = resolveKeyerStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(CLIP_KEYER_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const record = parsed as Record<string, unknown>;
    const rawMap =
      record.configsByKey && typeof record.configsByKey === "object"
        ? (record.configsByKey as Record<string, unknown>)
        : record;
    const restored: Record<string, KeyerConfig> = {};
    for (const [key, entry] of Object.entries(rawMap)) {
      if (!key?.includes("::") || !entry || typeof entry !== "object") continue;
      restored[key] = normalizeKeyerConfig(entry as Partial<KeyerConfig>);
    }
    return restored;
  } catch {
    return {};
  }
}

function writePersistedClipKeyers(snapshot: ClipKeyerStoreSnapshot): void {
  const storage = resolveKeyerStorage();
  if (!storage) return;
  try {
    storage.setItem(
      CLIP_KEYER_STORAGE_KEY,
      JSON.stringify({ version: 1, configsByKey: snapshot.configsByKey }),
    );
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function clearPersistedClipKeyers(): void {
  const storage = resolveKeyerStorage();
  if (!storage) return;
  try {
    storage.removeItem(CLIP_KEYER_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

let currentSnapshot: ClipKeyerStoreSnapshot = {
  configsByKey: readPersistedClipKeyers(),
};

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitSnapshot(next: ClipKeyerStoreSnapshot, persist = true): ClipKeyerStoreSnapshot {
  if (next === currentSnapshot) return currentSnapshot;
  currentSnapshot = next;
  if (persist) {
    writePersistedClipKeyers(currentSnapshot);
  }
  emitChange();
  return currentSnapshot;
}

export function getClipKeyerStoreSnapshot(): ClipKeyerStoreSnapshot {
  return currentSnapshot;
}

export function subscribeClipKeyerStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useClipKeyerStore(): ClipKeyerStoreSnapshot {
  return useSyncExternalStore(
    subscribeClipKeyerStore,
    getClipKeyerStoreSnapshot,
    getClipKeyerStoreSnapshot,
  );
}

/**
 * Returns the explicit `KeyerConfig` stored for `(projectId, clipId)`, or `null`
 * if the user has not configured a keyer on this clip yet.
 */
export function resolveClipKeyerConfig(
  snapshot: ClipKeyerStoreSnapshot,
  projectId: string | null | undefined,
  clipId: string | null | undefined,
): KeyerConfig | null {
  const key = buildClipKeyerKey(projectId, clipId);
  if (!key) return null;
  return snapshot.configsByKey[key] ?? null;
}

export const clipKeyerActions = {
  setClipKeyer(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    config: KeyerConfig,
  ): KeyerConfig | null {
    const key = buildClipKeyerKey(projectId, clipId);
    if (!key) return null;
    const normalized = normalizeKeyerConfig(config);
    commitSnapshot({
      configsByKey: {
        ...currentSnapshot.configsByKey,
        [key]: normalized,
      },
    });
    return normalized;
  },

  removeClipKeyer(projectId: string | null | undefined, clipId: string | null | undefined): void {
    const key = buildClipKeyerKey(projectId, clipId);
    if (!key || !Object.hasOwn(currentSnapshot.configsByKey, key)) return;
    const nextMap = { ...currentSnapshot.configsByKey };
    delete nextMap[key];
    commitSnapshot({ configsByKey: nextMap });
  },

  resetAllForTests(): void {
    clearPersistedClipKeyers();
    commitSnapshot({ configsByKey: {} }, false);
  },
};
