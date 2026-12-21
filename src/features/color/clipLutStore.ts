import { useSyncExternalStore } from "react";
import {
  applyImportedCubeText,
  clampLutIntensity,
  createDefaultLutGradingState,
  type LutGradingState,
  type LutImportOutcome,
} from "./LutBrowserPanel";
import { type ParsedLut, parseCubeLut, resolveActiveLut, serializeCubeLut } from "./lutCubeEngine";

export interface PersistedCustomLutEntry {
  readonly id: string;
  readonly title: string;
  readonly fileName?: string;
  readonly description?: string;
  readonly cubeText: string;
}

export interface ClipLutStoreState {
  readonly lutByClip: Record<string, LutGradingState>;
  readonly customLuts: readonly ParsedLut[];
  readonly importErrorByClip: Record<string, string | null>;
}

const CLIP_LUT_STORAGE_KEY = "shitateya.timeline.clipLuts.v1";

/**
 * Resolves browser persistence storage (`localStorage`, falling back to `sessionStorage`).
 * Returns `null` safely in non-browser / SSR / restricted environments.
 */
export function resolveLutStorage(): Storage | null {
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
    // Ignore restricted storage access
  }
  return null;
}

export function normalizeLutGradingState(raw: unknown): LutGradingState {
  if (!raw || typeof raw !== "object") {
    return createDefaultLutGradingState();
  }
  const obj = raw as Record<string, unknown>;
  const selectedLutId =
    typeof obj.selectedLutId === "string" && obj.selectedLutId.trim().length > 0
      ? obj.selectedLutId.trim()
      : null;
  const intensity = typeof obj.intensity === "number" ? clampLutIntensity(obj.intensity) : 1;
  const bypassed = Boolean(obj.bypassed);
  return { selectedLutId, intensity, bypassed };
}

export function serializeCustomLutsForStorage(
  customLuts: readonly ParsedLut[],
): PersistedCustomLutEntry[] {
  return customLuts.map((lut) => ({
    id: lut.id,
    title: lut.title,
    fileName: lut.fileName,
    description: lut.description,
    cubeText: serializeCubeLut(lut),
  }));
}

export function deserializeCustomLutsFromStorage(raw: unknown): ParsedLut[] {
  if (!Array.isArray(raw)) return [];
  const restored: ParsedLut[] = [];
  const seenIds = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.cubeText !== "string" || typeof obj.id !== "string") continue;
    const id = obj.id.trim();
    if (!id || seenIds.has(id)) continue;
    const parsed = parseCubeLut(obj.cubeText, {
      id,
      fallbackTitle: typeof obj.title === "string" ? obj.title : undefined,
      fileName: typeof obj.fileName === "string" ? obj.fileName : undefined,
      source: "custom",
      category: "custom",
      description: typeof obj.description === "string" ? obj.description : undefined,
    });
    if (parsed.ok) {
      seenIds.add(parsed.lut.id);
      restored.push(parsed.lut);
    }
  }
  return restored;
}

interface PersistedClipLutPayload {
  lutByClip?: Record<string, unknown>;
  customLuts?: unknown;
}

function readPersistedClipLutState(): Pick<ClipLutStoreState, "lutByClip" | "customLuts"> {
  const storage = resolveLutStorage();
  if (!storage) {
    return { lutByClip: {}, customLuts: [] };
  }
  try {
    const raw = storage.getItem(CLIP_LUT_STORAGE_KEY);
    if (!raw) {
      return { lutByClip: {}, customLuts: [] };
    }
    const parsed = JSON.parse(raw) as PersistedClipLutPayload;
    const lutByClip: Record<string, LutGradingState> = {};
    if (
      parsed &&
      typeof parsed === "object" &&
      parsed.lutByClip &&
      typeof parsed.lutByClip === "object"
    ) {
      for (const [clipId, entry] of Object.entries(parsed.lutByClip)) {
        if (clipId) {
          lutByClip[clipId] = normalizeLutGradingState(entry);
        }
      }
    }
    const customLuts = deserializeCustomLutsFromStorage(parsed?.customLuts);
    return { lutByClip, customLuts };
  } catch {
    return { lutByClip: {}, customLuts: [] };
  }
}

function writePersistedClipLutState(next: ClipLutStoreState): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    const payload = {
      lutByClip: next.lutByClip,
      customLuts: serializeCustomLutsForStorage(next.customLuts),
    };
    storage.setItem(CLIP_LUT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode write errors
  }
}

function clearPersistedClipLutState(): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    storage.removeItem(CLIP_LUT_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

function createInitialClipLutState(): ClipLutStoreState {
  const persisted = readPersistedClipLutState();
  return {
    lutByClip: persisted.lutByClip,
    customLuts: persisted.customLuts,
    importErrorByClip: {},
  };
}

let clipLutState: ClipLutStoreState = createInitialClipLutState();
const clipLutListeners = new Set<() => void>();

function emitClipLutState(): void {
  for (const listener of clipLutListeners) {
    listener();
  }
}

function updateClipLutState(
  updater: (prev: ClipLutStoreState) => ClipLutStoreState,
  persist = true,
): void {
  clipLutState = updater(clipLutState);
  if (persist) {
    writePersistedClipLutState(clipLutState);
  }
  emitClipLutState();
}

export function getClipLutStoreState(): ClipLutStoreState {
  return clipLutState;
}

export function subscribeClipLutStore(listener: () => void): () => void {
  clipLutListeners.add(listener);
  return () => {
    clipLutListeners.delete(listener);
  };
}

export function useClipLutStore(): ClipLutStoreState {
  return useSyncExternalStore(subscribeClipLutStore, getClipLutStoreState, getClipLutStoreState);
}

export function resolveClipLutGrading(
  storeState: ClipLutStoreState,
  clipId: string | null | undefined,
): LutGradingState {
  if (clipId && storeState.lutByClip[clipId]) {
    return storeState.lutByClip[clipId];
  }
  return createDefaultLutGradingState();
}

export function resolveClipActiveLut(
  storeState: ClipLutStoreState,
  clipId: string | null | undefined,
): { readonly lut: ParsedLut; readonly intensity: number } | null {
  if (!clipId) return null;
  const grading = resolveClipLutGrading(storeState, clipId);
  if (grading.bypassed || !grading.selectedLutId) return null;
  const intensity = clampLutIntensity(grading.intensity);
  if (intensity <= 0) return null;
  const lut = resolveActiveLut(grading.selectedLutId, storeState.customLuts);
  if (!lut) return null;
  return { lut, intensity };
}

export const clipLutActions = {
  setClipLutGrading(clipId: string, grading: LutGradingState): LutGradingState {
    const normalized = normalizeLutGradingState(grading);
    updateClipLutState((prev) => ({
      ...prev,
      lutByClip: {
        ...prev.lutByClip,
        [clipId]: normalized,
      },
      importErrorByClip: {
        ...prev.importErrorByClip,
        [clipId]: null,
      },
    }));
    return normalized;
  },

  selectClipLut(clipId: string, lutId: string | null): LutGradingState {
    const current = resolveClipLutGrading(clipLutState, clipId);
    return clipLutActions.setClipLutGrading(clipId, {
      selectedLutId: lutId,
      intensity: current.intensity,
      bypassed: false,
    });
  },

  setClipLutIntensity(clipId: string, intensity: number): LutGradingState {
    const current = resolveClipLutGrading(clipLutState, clipId);
    return clipLutActions.setClipLutGrading(clipId, {
      ...current,
      intensity: clampLutIntensity(intensity),
    });
  },

  setClipLutBypass(clipId: string, bypassed: boolean): LutGradingState {
    const current = resolveClipLutGrading(clipLutState, clipId);
    return clipLutActions.setClipLutGrading(clipId, {
      ...current,
      bypassed: Boolean(bypassed),
    });
  },

  addCustomLut(lut: ParsedLut): ParsedLut {
    updateClipLutState((prev) => {
      const deduped = prev.customLuts.filter((item) => item.id !== lut.id);
      return {
        ...prev,
        customLuts: [lut, ...deduped],
      };
    });
    return lut;
  },

  importClipCubeText(clipId: string, rawText: string, fileName: string): LutImportOutcome {
    const current = resolveClipLutGrading(clipLutState, clipId);
    const outcome = applyImportedCubeText(rawText, fileName, current, clipLutState.customLuts);
    if (!outcome.ok || !outcome.importedLut) {
      updateClipLutState(
        (prev) => ({
          ...prev,
          importErrorByClip: {
            ...prev.importErrorByClip,
            [clipId]: outcome.errorMessage ?? ".cube ファイルの読み込みに失敗しました。",
          },
        }),
        false,
      );
      return outcome;
    }

    updateClipLutState((prev) => ({
      ...prev,
      lutByClip: {
        ...prev.lutByClip,
        [clipId]: outcome.nextState,
      },
      customLuts: outcome.nextCustomLuts,
      importErrorByClip: {
        ...prev.importErrorByClip,
        [clipId]: null,
      },
    }));
    return outcome;
  },

  clearClipImportError(clipId: string): void {
    updateClipLutState(
      (prev) => ({
        ...prev,
        importErrorByClip: {
          ...prev.importErrorByClip,
          [clipId]: null,
        },
      }),
      false,
    );
  },

  resetClipLutGrading(clipId: string): LutGradingState {
    const defaults = createDefaultLutGradingState();
    updateClipLutState((prev) => ({
      ...prev,
      lutByClip: {
        ...prev.lutByClip,
        [clipId]: defaults,
      },
      importErrorByClip: {
        ...prev.importErrorByClip,
        [clipId]: null,
      },
    }));
    return defaults;
  },

  hydrateFromStorage(): ClipLutStoreState {
    clipLutState = createInitialClipLutState();
    emitClipLutState();
    return clipLutState;
  },

  resetClipLutState(options?: { clearStorage?: boolean }): void {
    if (options?.clearStorage !== false) {
      clearPersistedClipLutState();
    }
    clipLutState = {
      lutByClip: {},
      customLuts: [],
      importErrorByClip: {},
    };
    emitClipLutState();
  },
};
