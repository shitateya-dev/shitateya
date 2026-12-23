/**
 * Dedicated referentially stable store for Fairlight Voice Cleanup Studio (Issue #369).
 *
 * Persists per-project / per-track `VoiceCleanupSpec` + A/B comparison state to
 * `localStorage` under `projectId::trackId` keys and exposes `useSyncExternalStore` hooks.
 */

import { useSyncExternalStore } from "react";
import {
  createDefaultVoiceCleanupSpec,
  createVoiceCleanupSpecFromPreset,
  normalizeVoiceCleanupSpec,
  type VoiceCleanupPresetId,
  type VoiceCleanupSpec,
} from "./voiceCleanupEngine";

export interface VoiceCleanupTrackState {
  readonly spec: VoiceCleanupSpec;
  readonly bypassCompare: boolean;
}

export interface VoiceCleanupStoreState {
  readonly entries: Readonly<Record<string, VoiceCleanupTrackState>>;
}

export const VOICE_CLEANUP_STORAGE_KEY = "shitateya.fairlight.voiceCleanup.v1";

const DEFAULT_PROJECT_KEY = "__default__";
const DEFAULT_TRACK_KEY = "master";

export const DEFAULT_VOICE_CLEANUP_TRACK_STATE: VoiceCleanupTrackState = Object.freeze({
  spec: Object.freeze(createDefaultVoiceCleanupSpec()),
  bypassCompare: false,
});

export function makeVoiceCleanupStorageKey(
  projectId: string | null | undefined,
  trackId: string | null | undefined,
): string {
  const normProject =
    typeof projectId === "string" && projectId.trim().length > 0
      ? projectId.trim()
      : DEFAULT_PROJECT_KEY;
  const normTrack =
    typeof trackId === "string" && trackId.trim().length > 0 ? trackId.trim() : DEFAULT_TRACK_KEY;
  return `${normProject}::${normTrack}`;
}

export function resolveVoiceCleanupStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to sessionStorage below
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

function normalizeTrackState(raw: unknown): VoiceCleanupTrackState {
  if (!raw || typeof raw !== "object") {
    return DEFAULT_VOICE_CLEANUP_TRACK_STATE;
  }
  const obj = raw as { spec?: unknown; bypassCompare?: unknown };
  return {
    spec: normalizeVoiceCleanupSpec(obj.spec),
    bypassCompare: Boolean(obj.bypassCompare),
  };
}

function readPersistedStoreState(): VoiceCleanupStoreState {
  const storage = resolveVoiceCleanupStorage();
  if (!storage) {
    return { entries: {} };
  }
  try {
    const raw = storage.getItem(VOICE_CLEANUP_STORAGE_KEY);
    if (!raw) {
      return { entries: {} };
    }
    const parsed = JSON.parse(raw) as { entries?: Record<string, unknown> };
    if (!parsed || typeof parsed !== "object" || !parsed.entries) {
      return { entries: {} };
    }
    const entries: Record<string, VoiceCleanupTrackState> = {};
    for (const [key, value] of Object.entries(parsed.entries)) {
      if (key.includes("::")) {
        entries[key] = normalizeTrackState(value);
      }
    }
    return { entries };
  } catch {
    return { entries: {} };
  }
}

function writePersistedStoreState(state: VoiceCleanupStoreState): void {
  const storage = resolveVoiceCleanupStorage();
  if (!storage) return;
  try {
    storage.setItem(VOICE_CLEANUP_STORAGE_KEY, JSON.stringify({ entries: state.entries }));
  } catch {
    // Ignore storage quota / private mode write failures
  }
}

function clearPersistedStoreState(): void {
  const storage = resolveVoiceCleanupStorage();
  if (!storage) return;
  try {
    storage.removeItem(VOICE_CLEANUP_STORAGE_KEY);
  } catch {
    // Ignore storage removal failures
  }
}

let voiceCleanupState: VoiceCleanupStoreState = readPersistedStoreState();
const voiceCleanupListeners = new Set<() => void>();

function emitVoiceCleanupChange(): void {
  for (const listener of voiceCleanupListeners) {
    listener();
  }
}

function commitVoiceCleanupState(
  updater: (prev: VoiceCleanupStoreState) => VoiceCleanupStoreState,
  persist = true,
): void {
  const next = updater(voiceCleanupState);
  if (next === voiceCleanupState) {
    return;
  }
  voiceCleanupState = next;
  if (persist) {
    writePersistedStoreState(voiceCleanupState);
  }
  emitVoiceCleanupChange();
}

export function getVoiceCleanupStoreState(): VoiceCleanupStoreState {
  return voiceCleanupState;
}

export function subscribeVoiceCleanupStore(listener: () => void): () => void {
  voiceCleanupListeners.add(listener);
  return () => {
    voiceCleanupListeners.delete(listener);
  };
}

export function resolveVoiceCleanupTrackState(
  storeState: VoiceCleanupStoreState,
  projectId: string | null | undefined,
  trackId: string | null | undefined,
): VoiceCleanupTrackState {
  const key = makeVoiceCleanupStorageKey(projectId, trackId);
  return storeState.entries[key] ?? DEFAULT_VOICE_CLEANUP_TRACK_STATE;
}

export function useVoiceCleanupStore(): VoiceCleanupStoreState {
  return useSyncExternalStore(
    subscribeVoiceCleanupStore,
    getVoiceCleanupStoreState,
    getVoiceCleanupStoreState,
  );
}

export function useVoiceCleanupTrackState(
  projectId: string | null | undefined,
  trackId: string | null | undefined,
): VoiceCleanupTrackState {
  const storeState = useVoiceCleanupStore();
  return resolveVoiceCleanupTrackState(storeState, projectId, trackId);
}

const PROCESSING_PARAM_KEYS: ReadonlySet<keyof VoiceCleanupSpec> = new Set([
  "voiceIsolationPct",
  "rumbleCutHz",
  "deEsserReductionDb",
  "deEsserFreqHz",
  "humRemovalMode",
  "clarityBoostDb",
]);

export const voiceCleanupActions = {
  getTrackState(
    projectId: string | null | undefined,
    trackId: string | null | undefined,
  ): VoiceCleanupTrackState {
    return resolveVoiceCleanupTrackState(voiceCleanupState, projectId, trackId);
  },

  applyPreset(
    projectId: string | null | undefined,
    trackId: string | null | undefined,
    presetId: VoiceCleanupPresetId,
  ): VoiceCleanupTrackState {
    const key = makeVoiceCleanupStorageKey(projectId, trackId);
    const nextEntry: VoiceCleanupTrackState = {
      spec: createVoiceCleanupSpecFromPreset(presetId),
      bypassCompare: false,
    };
    commitVoiceCleanupState((prev) => ({
      entries: {
        ...prev.entries,
        [key]: nextEntry,
      },
    }));
    return nextEntry;
  },

  updateSpec(
    projectId: string | null | undefined,
    trackId: string | null | undefined,
    patch: Partial<VoiceCleanupSpec>,
    options?: { autoEnable?: boolean },
  ): VoiceCleanupTrackState {
    const key = makeVoiceCleanupStorageKey(projectId, trackId);
    const current = resolveVoiceCleanupTrackState(voiceCleanupState, projectId, trackId);
    const autoEnable = options?.autoEnable ?? true;

    const touchesProcessingParam = (Object.keys(patch) as Array<keyof VoiceCleanupSpec>).some((k) =>
      PROCESSING_PARAM_KEYS.has(k),
    );
    const nextEnabled =
      patch.enabled !== undefined
        ? patch.enabled
        : autoEnable && touchesProcessingParam
          ? true
          : current.spec.enabled;
    const nextPresetId =
      patch.presetId !== undefined
        ? patch.presetId
        : touchesProcessingParam
          ? "custom"
          : current.spec.presetId;

    const nextSpec = normalizeVoiceCleanupSpec({
      ...current.spec,
      ...patch,
      enabled: nextEnabled,
      presetId: nextPresetId,
    });

    const nextEntry: VoiceCleanupTrackState = {
      spec: nextSpec,
      bypassCompare: touchesProcessingParam ? false : current.bypassCompare,
    };
    commitVoiceCleanupState((prev) => ({
      entries: {
        ...prev.entries,
        [key]: nextEntry,
      },
    }));
    return nextEntry;
  },

  setEnabled(
    projectId: string | null | undefined,
    trackId: string | null | undefined,
    enabled: boolean,
  ): VoiceCleanupTrackState {
    return voiceCleanupActions.updateSpec(projectId, trackId, { enabled }, { autoEnable: false });
  },

  setBypassCompare(
    projectId: string | null | undefined,
    trackId: string | null | undefined,
    bypassCompare: boolean,
  ): VoiceCleanupTrackState {
    const key = makeVoiceCleanupStorageKey(projectId, trackId);
    const current = resolveVoiceCleanupTrackState(voiceCleanupState, projectId, trackId);
    if (current.bypassCompare === bypassCompare) {
      return current;
    }
    const nextEntry: VoiceCleanupTrackState = {
      spec: current.spec,
      bypassCompare,
    };
    commitVoiceCleanupState((prev) => ({
      entries: {
        ...prev.entries,
        [key]: nextEntry,
      },
    }));
    return nextEntry;
  },

  toggleBypassCompare(
    projectId: string | null | undefined,
    trackId: string | null | undefined,
  ): VoiceCleanupTrackState {
    const current = resolveVoiceCleanupTrackState(voiceCleanupState, projectId, trackId);
    return voiceCleanupActions.setBypassCompare(projectId, trackId, !current.bypassCompare);
  },

  replaceSpecPreservingBypass(
    projectId: string | null | undefined,
    trackId: string | null | undefined,
    nextSpec: VoiceCleanupSpec,
  ): VoiceCleanupTrackState {
    const key = makeVoiceCleanupStorageKey(projectId, trackId);
    const current = resolveVoiceCleanupTrackState(voiceCleanupState, projectId, trackId);
    const nextEntry: VoiceCleanupTrackState = {
      spec: normalizeVoiceCleanupSpec(nextSpec),
      bypassCompare: current.bypassCompare,
    };
    commitVoiceCleanupState((prev) => ({
      entries: {
        ...prev.entries,
        [key]: nextEntry,
      },
    }));
    return nextEntry;
  },

  restoreTrackState(
    projectId: string | null | undefined,
    trackId: string | null | undefined,
    nextState: VoiceCleanupTrackState,
  ): VoiceCleanupTrackState {
    const key = makeVoiceCleanupStorageKey(projectId, trackId);
    const nextEntry: VoiceCleanupTrackState = {
      spec: normalizeVoiceCleanupSpec(nextState.spec),
      bypassCompare: Boolean(nextState.bypassCompare),
    };
    commitVoiceCleanupState((prev) => ({
      entries: {
        ...prev.entries,
        [key]: nextEntry,
      },
    }));
    return nextEntry;
  },

  resetTrack(
    projectId: string | null | undefined,
    trackId: string | null | undefined,
  ): VoiceCleanupTrackState {
    const key = makeVoiceCleanupStorageKey(projectId, trackId);
    commitVoiceCleanupState((prev) => {
      if (!(key in prev.entries)) {
        return prev;
      }
      const nextEntries = { ...prev.entries };
      delete nextEntries[key];
      return { entries: nextEntries };
    });
    return DEFAULT_VOICE_CLEANUP_TRACK_STATE;
  },

  hydrateProjectFromBackend(
    projectId: string | null | undefined,
    trackStates: Readonly<Record<string, VoiceCleanupTrackState>>,
  ): VoiceCleanupStoreState {
    const projectPrefix = makeVoiceCleanupStorageKey(projectId, "master").slice(
      0,
      -"master".length,
    );
    commitVoiceCleanupState((prev) => {
      const nextEntries: Record<string, VoiceCleanupTrackState> = {};
      for (const [key, value] of Object.entries(prev.entries)) {
        if (!key.startsWith(projectPrefix)) {
          nextEntries[key] = value;
        }
      }
      for (const [trackId, entry] of Object.entries(trackStates)) {
        const key = makeVoiceCleanupStorageKey(projectId, trackId);
        nextEntries[key] = {
          spec: normalizeVoiceCleanupSpec(entry.spec),
          bypassCompare: Boolean(entry.bypassCompare),
        };
      }
      return { entries: nextEntries };
    });
    return voiceCleanupState;
  },

  hydrateFromStorage(): VoiceCleanupStoreState {
    voiceCleanupState = readPersistedStoreState();
    emitVoiceCleanupChange();
    return voiceCleanupState;
  },

  resetStoreForTests(clearStorage = true): void {
    if (clearStorage) {
      clearPersistedStoreState();
    }
    voiceCleanupState = { entries: {} };
    emitVoiceCleanupChange();
  },
};
