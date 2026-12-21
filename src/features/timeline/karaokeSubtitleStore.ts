import { useSyncExternalStore } from "react";
import {
  buildKaraokeConfigFromPreset,
  DEFAULT_KARAOKE_SUBTITLE_CONFIG,
  type KaraokePresetId,
  type KaraokeSubtitleConfig,
  normalizeKaraokeSubtitleConfig,
} from "./karaokeSubtitleEngine";

export const KARAOKE_SUBTITLE_STORAGE_KEY = "shitateya:karaoke-subtitle-studio:v1";

export interface ProjectKaraokeSubtitleState {
  readonly defaultConfig: KaraokeSubtitleConfig;
  readonly byCueId: Readonly<Record<string, KaraokeSubtitleConfig>>;
}

export interface KaraokeSubtitleStoreSnapshot {
  readonly byProjectId: Readonly<Record<string, ProjectKaraokeSubtitleState>>;
}

const DEFAULT_PROJECT_KEY = "__default__";

const EMPTY_PROJECT_STATE: ProjectKaraokeSubtitleState = Object.freeze({
  defaultConfig: DEFAULT_KARAOKE_SUBTITLE_CONFIG,
  byCueId: Object.freeze({}),
});

function resolveProjectKey(projectId: string | null | undefined): string {
  const trimmed = projectId?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : DEFAULT_PROJECT_KEY;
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

function createEmptySnapshot(): KaraokeSubtitleStoreSnapshot {
  return { byProjectId: {} };
}

function sanitizePersistedSnapshot(raw: unknown): KaraokeSubtitleStoreSnapshot {
  if (!raw || typeof raw !== "object") return createEmptySnapshot();
  const root = raw as Record<string, unknown>;
  const rawProjects = root.byProjectId;
  if (!rawProjects || typeof rawProjects !== "object") return createEmptySnapshot();

  const byProjectId: Record<string, ProjectKaraokeSubtitleState> = {};
  for (const [projectKey, rawEntry] of Object.entries(rawProjects as Record<string, unknown>)) {
    if (!projectKey || !rawEntry || typeof rawEntry !== "object") continue;
    const entry = rawEntry as Record<string, unknown>;
    const defaultConfig = normalizeKaraokeSubtitleConfig(
      entry.defaultConfig as Partial<KaraokeSubtitleConfig> | undefined,
    );
    const byCueId: Record<string, KaraokeSubtitleConfig> = {};
    if (entry.byCueId && typeof entry.byCueId === "object") {
      for (const [cueId, rawCueCfg] of Object.entries(entry.byCueId as Record<string, unknown>)) {
        if (!cueId || !rawCueCfg || typeof rawCueCfg !== "object") continue;
        byCueId[cueId] = normalizeKaraokeSubtitleConfig(
          rawCueCfg as Partial<KaraokeSubtitleConfig>,
        );
      }
    }
    byProjectId[projectKey] = { defaultConfig, byCueId };
  }

  return { byProjectId };
}

function readPersistedSnapshot(storageOverride?: Storage | null): KaraokeSubtitleStoreSnapshot {
  const storage = getBrowserStorage(storageOverride);
  if (!storage) return createEmptySnapshot();
  try {
    const raw = storage.getItem(KARAOKE_SUBTITLE_STORAGE_KEY);
    if (!raw) return createEmptySnapshot();
    return sanitizePersistedSnapshot(JSON.parse(raw));
  } catch {
    return createEmptySnapshot();
  }
}

function persistSnapshot(
  snapshot: KaraokeSubtitleStoreSnapshot,
  storageOverride?: Storage | null,
): void {
  const storage = getBrowserStorage(storageOverride);
  if (!storage) return;
  try {
    storage.setItem(KARAOKE_SUBTITLE_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // Storage quota or restricted sandbox: keep in-memory state cleanly
  }
}

let storeSnapshot: KaraokeSubtitleStoreSnapshot = readPersistedSnapshot();
const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitSnapshot(
  next: KaraokeSubtitleStoreSnapshot,
  storageOverride?: Storage | null,
): KaraokeSubtitleStoreSnapshot {
  storeSnapshot = next;
  persistSnapshot(next, storageOverride);
  emitChange();
  return next;
}

function updateProjectBucket(
  projectId: string | null | undefined,
  updater: (current: ProjectKaraokeSubtitleState) => ProjectKaraokeSubtitleState,
  storageOverride?: Storage | null,
): ProjectKaraokeSubtitleState {
  const projectKey = resolveProjectKey(projectId);
  const current = storeSnapshot.byProjectId[projectKey] ?? EMPTY_PROJECT_STATE;
  const nextBucket = updater(current);
  commitSnapshot(
    {
      byProjectId: {
        ...storeSnapshot.byProjectId,
        [projectKey]: nextBucket,
      },
    },
    storageOverride,
  );
  return nextBucket;
}

export function getKaraokeSubtitleStoreSnapshot(): KaraokeSubtitleStoreSnapshot {
  return storeSnapshot;
}

export function subscribeKaraokeSubtitleStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useKaraokeSubtitleStore(): KaraokeSubtitleStoreSnapshot {
  return useSyncExternalStore(
    subscribeKaraokeSubtitleStore,
    getKaraokeSubtitleStoreSnapshot,
    getKaraokeSubtitleStoreSnapshot,
  );
}

/**
 * Pure selector that resolves the active karaoke & preset config for a cue,
 * falling back to the project-wide default config, then the frozen factory default.
 */
export function resolveKaraokeCueConfig(
  snapshot: KaraokeSubtitleStoreSnapshot,
  projectId: string | null | undefined,
  cueId: string | null | undefined,
): KaraokeSubtitleConfig {
  const projectKey = resolveProjectKey(projectId);
  const bucket = snapshot.byProjectId[projectKey];
  if (!bucket) return DEFAULT_KARAOKE_SUBTITLE_CONFIG;
  if (cueId && Object.hasOwn(bucket.byCueId, cueId)) {
    return bucket.byCueId[cueId];
  }
  return bucket.defaultConfig;
}

export function resolveProjectKaraokeDefaultConfig(
  snapshot: KaraokeSubtitleStoreSnapshot,
  projectId: string | null | undefined,
): KaraokeSubtitleConfig {
  const projectKey = resolveProjectKey(projectId);
  return snapshot.byProjectId[projectKey]?.defaultConfig ?? DEFAULT_KARAOKE_SUBTITLE_CONFIG;
}

export function countProjectKaraokeCueOverrides(
  snapshot: KaraokeSubtitleStoreSnapshot,
  projectId: string | null | undefined,
): number {
  const projectKey = resolveProjectKey(projectId);
  const bucket = snapshot.byProjectId[projectKey];
  if (!bucket) return 0;
  return Object.keys(bucket.byCueId).length;
}

export const karaokeSubtitleActions = {
  getCueConfig(
    projectId: string | null | undefined,
    cueId: string | null | undefined,
  ): KaraokeSubtitleConfig {
    return resolveKaraokeCueConfig(storeSnapshot, projectId, cueId);
  },

  setCueConfig(
    projectId: string | null | undefined,
    cueId: string,
    config: KaraokeSubtitleConfig,
    storageOverride?: Storage | null,
  ): KaraokeSubtitleConfig {
    const normalized = normalizeKaraokeSubtitleConfig(config);
    updateProjectBucket(
      projectId,
      (current) => ({
        ...current,
        byCueId: {
          ...current.byCueId,
          [cueId]: normalized,
        },
      }),
      storageOverride,
    );
    return normalized;
  },

  patchCueConfig(
    projectId: string | null | undefined,
    cueId: string | null | undefined,
    patch: Partial<KaraokeSubtitleConfig>,
    storageOverride?: Storage | null,
  ): KaraokeSubtitleConfig {
    const currentConfig = resolveKaraokeCueConfig(storeSnapshot, projectId, cueId);
    const nextConfig = normalizeKaraokeSubtitleConfig({
      ...currentConfig,
      ...patch,
    });
    if (cueId) {
      updateProjectBucket(
        projectId,
        (current) => ({
          ...current,
          byCueId: {
            ...current.byCueId,
            [cueId]: nextConfig,
          },
        }),
        storageOverride,
      );
    } else {
      updateProjectBucket(
        projectId,
        (current) => ({
          ...current,
          defaultConfig: nextConfig,
        }),
        storageOverride,
      );
    }
    return nextConfig;
  },

  applyPresetToCue(
    projectId: string | null | undefined,
    cueId: string | null | undefined,
    presetId: KaraokePresetId,
    storageOverride?: Storage | null,
  ): KaraokeSubtitleConfig {
    const presetConfig = buildKaraokeConfigFromPreset(presetId);
    if (cueId) {
      return karaokeSubtitleActions.setCueConfig(projectId, cueId, presetConfig, storageOverride);
    }
    updateProjectBucket(
      projectId,
      (current) => ({
        ...current,
        defaultConfig: presetConfig,
      }),
      storageOverride,
    );
    return presetConfig;
  },

  applyConfigToAllCues(
    projectId: string | null | undefined,
    cueIds: readonly string[],
    config: KaraokeSubtitleConfig,
    storageOverride?: Storage | null,
  ): KaraokeSubtitleConfig {
    const normalized = normalizeKaraokeSubtitleConfig(config);
    updateProjectBucket(
      projectId,
      (current) => {
        const nextByCueId: Record<string, KaraokeSubtitleConfig> = { ...current.byCueId };
        for (const cueId of cueIds) {
          if (cueId) {
            nextByCueId[cueId] = normalized;
          }
        }
        return {
          defaultConfig: normalized,
          byCueId: nextByCueId,
        };
      },
      storageOverride,
    );
    return normalized;
  },

  applyPresetToAllCues(
    projectId: string | null | undefined,
    cueIds: readonly string[],
    presetId: KaraokePresetId,
    storageOverride?: Storage | null,
  ): KaraokeSubtitleConfig {
    const presetConfig = buildKaraokeConfigFromPreset(presetId);
    return karaokeSubtitleActions.applyConfigToAllCues(
      projectId,
      cueIds,
      presetConfig,
      storageOverride,
    );
  },

  resetCueConfig(
    projectId: string | null | undefined,
    cueId: string | null | undefined,
    storageOverride?: Storage | null,
  ): KaraokeSubtitleConfig {
    const resetConfig = DEFAULT_KARAOKE_SUBTITLE_CONFIG;
    if (!cueId) {
      updateProjectBucket(
        projectId,
        (current) => ({
          ...current,
          defaultConfig: resetConfig,
        }),
        storageOverride,
      );
      return resetConfig;
    }

    updateProjectBucket(
      projectId,
      (current) => ({
        ...current,
        byCueId: {
          ...current.byCueId,
          [cueId]: resetConfig,
        },
      }),
      storageOverride,
    );
    return resetConfig;
  },

  resetProjectConfig(projectId: string | null | undefined, storageOverride?: Storage | null): void {
    const projectKey = resolveProjectKey(projectId);
    if (!Object.hasOwn(storeSnapshot.byProjectId, projectKey)) return;
    const nextByProjectId = { ...storeSnapshot.byProjectId };
    delete nextByProjectId[projectKey];
    commitSnapshot({ byProjectId: nextByProjectId }, storageOverride);
  },

  hydrateFromStorage(storageOverride?: Storage | null): KaraokeSubtitleStoreSnapshot {
    storeSnapshot = readPersistedSnapshot(storageOverride);
    emitChange();
    return storeSnapshot;
  },

  resetAll(options?: { readonly clearStorage?: boolean; readonly storage?: Storage | null }): void {
    storeSnapshot = createEmptySnapshot();
    if (options?.clearStorage) {
      const storage = getBrowserStorage(options.storage);
      try {
        storage?.removeItem(KARAOKE_SUBTITLE_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
    }
    emitChange();
  },
};
