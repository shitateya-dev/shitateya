import { useSyncExternalStore } from "react";
import {
  applyGradientPreset,
  applyPatternPreset,
  type CustomGradientPreset,
  createDefaultLayerGradientPatternConfig,
  type GradientFillSpec,
  type GradientPresetId,
  hasActiveGradientPattern,
  importCustomGradientsJson,
  type LayerGradientPatternConfig,
  MAX_CUSTOM_GRADIENT_PRESETS,
  normalizeLayerGradientPatternConfig,
  type PatternFillSpec,
  type PatternPresetId,
  removeCustomGradientPresetById,
  sanitizeCustomGradientPreset,
  validateAndCreateCustomGradientPreset,
} from "./gradientPatternEngine";

export const PHOTO_GRADIENT_PATTERN_STORAGE_KEY = "shitateya.photo.gradientPattern.v1";

export interface GradientPatternStoreState {
  readonly byProject: Readonly<
    Record<string, Readonly<Record<string, LayerGradientPatternConfig>>>
  >;
  readonly unscoped: Readonly<Record<string, LayerGradientPatternConfig>>;
  readonly customPresets: readonly CustomGradientPreset[];
}

const DEFAULT_LAYER_CONFIG: LayerGradientPatternConfig = Object.freeze(
  createDefaultLayerGradientPatternConfig(),
);

const EMPTY_LAYER_MAP: Readonly<Record<string, LayerGradientPatternConfig>> = Object.freeze({});

function createEmptyStoreState(): GradientPatternStoreState {
  return {
    byProject: {},
    unscoped: {},
    customPresets: [],
  };
}

function getStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
      return null;
    }
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readPersistedState(): GradientPatternStoreState {
  const storage = getStorage();
  if (!storage) return createEmptyStoreState();
  try {
    const raw = storage.getItem(PHOTO_GRADIENT_PATTERN_STORAGE_KEY);
    if (!raw) return createEmptyStoreState();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return createEmptyStoreState();

    const record = parsed as Record<string, unknown>;
    const unscoped: Record<string, LayerGradientPatternConfig> = {};
    if (record.unscoped && typeof record.unscoped === "object") {
      for (const [layerId, entry] of Object.entries(record.unscoped as Record<string, unknown>)) {
        if (!layerId) continue;
        unscoped[layerId] = normalizeLayerGradientPatternConfig(entry);
      }
    }

    const byProject: Record<string, Record<string, LayerGradientPatternConfig>> = {};
    if (record.byProject && typeof record.byProject === "object") {
      for (const [projectId, layerMap] of Object.entries(
        record.byProject as Record<string, unknown>,
      )) {
        if (!projectId || !layerMap || typeof layerMap !== "object") continue;
        const normalizedMap: Record<string, LayerGradientPatternConfig> = {};
        for (const [layerId, entry] of Object.entries(layerMap as Record<string, unknown>)) {
          if (!layerId) continue;
          normalizedMap[layerId] = normalizeLayerGradientPatternConfig(entry);
        }
        if (Object.keys(normalizedMap).length > 0) {
          byProject[projectId] = normalizedMap;
        }
      }
    }

    const customPresets: CustomGradientPreset[] = [];
    if (Array.isArray(record.customPresets)) {
      const seenNames = new Set<string>();
      for (let i = 0; i < record.customPresets.length; i += 1) {
        const sanitized = sanitizeCustomGradientPreset(record.customPresets[i], i + 1);
        if (!sanitized) continue;
        const lower = sanitized.name.trim().toLowerCase();
        if (seenNames.has(lower)) continue;
        seenNames.add(lower);
        customPresets.push(sanitized);
        if (customPresets.length >= MAX_CUSTOM_GRADIENT_PRESETS) break;
      }
    }

    return { byProject, unscoped, customPresets };
  } catch {
    return createEmptyStoreState();
  }
}

function persistState(state: GradientPatternStoreState): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      PHOTO_GRADIENT_PATTERN_STORAGE_KEY,
      JSON.stringify({
        byProject: state.byProject,
        unscoped: state.unscoped,
        customPresets: state.customPresets,
      }),
    );
  } catch {
    // ストレージ制限環境ではインメモリ状態のみを維持する
  }
}

let currentState: GradientPatternStoreState = readPersistedState();
const listeners = new Set<() => void>();

function emit(next: GradientPatternStoreState, persist = true): GradientPatternStoreState {
  currentState = next;
  if (persist) {
    persistState(next);
  }
  for (const listener of listeners) {
    listener();
  }
  return next;
}

export function getGradientPatternState(): GradientPatternStoreState {
  return currentState;
}

export function subscribeGradientPatternState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useGradientPatternState(): GradientPatternStoreState {
  return useSyncExternalStore(
    subscribeGradientPatternState,
    getGradientPatternState,
    getGradientPatternState,
  );
}

export function resolveLayerGradientPattern(
  state: GradientPatternStoreState,
  layerId: string | null | undefined,
  projectId?: string | null,
): LayerGradientPatternConfig {
  if (!layerId) return DEFAULT_LAYER_CONFIG;
  if (projectId && state.byProject[projectId]?.[layerId]) {
    return state.byProject[projectId][layerId];
  }
  if (state.unscoped[layerId]) {
    return state.unscoped[layerId];
  }
  return DEFAULT_LAYER_CONFIG;
}

export function resolveProjectGradientPatternMap(
  state: GradientPatternStoreState,
  projectId?: string | null,
): Readonly<Record<string, LayerGradientPatternConfig>> {
  const hasUnscoped = Object.keys(state.unscoped).length > 0;
  const projectMap = projectId ? state.byProject[projectId] : undefined;
  if (!projectMap && !hasUnscoped) {
    return EMPTY_LAYER_MAP;
  }
  if (projectMap && !hasUnscoped) {
    return projectMap;
  }
  if (!projectMap && hasUnscoped) {
    return state.unscoped;
  }
  return {
    ...state.unscoped,
    ...projectMap,
  };
}

export function hasActiveGradientPatternForLayer(
  state: GradientPatternStoreState,
  layerId: string | null | undefined,
  projectId?: string | null,
): boolean {
  return hasActiveGradientPattern(resolveLayerGradientPattern(state, layerId, projectId));
}

function commitLayerConfig(
  layerId: string,
  config: LayerGradientPatternConfig,
  projectId?: string | null,
): LayerGradientPatternConfig {
  const normalized = normalizeLayerGradientPatternConfig(config);
  if (projectId) {
    const existingProjectMap = currentState.byProject[projectId] ?? {};
    emit({
      ...currentState,
      byProject: {
        ...currentState.byProject,
        [projectId]: {
          ...existingProjectMap,
          [layerId]: normalized,
        },
      },
    });
    return normalized;
  }
  emit({
    ...currentState,
    unscoped: {
      ...currentState.unscoped,
      [layerId]: normalized,
    },
  });
  return normalized;
}

export const gradientPatternActions = {
  setLayerConfig(
    layerId: string,
    config: LayerGradientPatternConfig,
    projectId?: string | null,
  ): LayerGradientPatternConfig {
    return commitLayerConfig(layerId, config, projectId);
  },

  updateLayerGradient(
    layerId: string,
    patch: Partial<GradientFillSpec>,
    projectId?: string | null,
  ): LayerGradientPatternConfig {
    const prev = resolveLayerGradientPattern(currentState, layerId, projectId);
    return commitLayerConfig(
      layerId,
      {
        ...prev,
        activeTab: "gradient",
        gradient: {
          ...prev.gradient,
          ...patch,
        },
      },
      projectId,
    );
  },

  updateLayerPattern(
    layerId: string,
    patch: Partial<PatternFillSpec>,
    projectId?: string | null,
  ): LayerGradientPatternConfig {
    const prev = resolveLayerGradientPattern(currentState, layerId, projectId);
    return commitLayerConfig(
      layerId,
      {
        ...prev,
        activeTab: "pattern",
        pattern: {
          ...prev.pattern,
          ...patch,
        },
      },
      projectId,
    );
  },

  applyGradientPreset(
    layerId: string,
    presetId: GradientPresetId,
    projectId?: string | null,
  ): LayerGradientPatternConfig {
    const prev = resolveLayerGradientPattern(currentState, layerId, projectId);
    return commitLayerConfig(layerId, applyGradientPreset(presetId, prev), projectId);
  },

  applyPatternPreset(
    layerId: string,
    presetId: PatternPresetId,
    projectId?: string | null,
  ): LayerGradientPatternConfig {
    const prev = resolveLayerGradientPattern(currentState, layerId, projectId);
    return commitLayerConfig(layerId, applyPatternPreset(presetId, prev), projectId);
  },

  toggleGradientEnabled(layerId: string, projectId?: string | null): LayerGradientPatternConfig {
    const prev = resolveLayerGradientPattern(currentState, layerId, projectId);
    return commitLayerConfig(
      layerId,
      {
        ...prev,
        gradient: {
          ...prev.gradient,
          enabled: !prev.gradient.enabled,
        },
      },
      projectId,
    );
  },

  togglePatternEnabled(layerId: string, projectId?: string | null): LayerGradientPatternConfig {
    const prev = resolveLayerGradientPattern(currentState, layerId, projectId);
    return commitLayerConfig(
      layerId,
      {
        ...prev,
        pattern: {
          ...prev.pattern,
          enabled: !prev.pattern.enabled,
        },
      },
      projectId,
    );
  },

  resetLayerConfig(layerId: string, projectId?: string | null): LayerGradientPatternConfig {
    if (projectId) {
      const existingProjectMap = currentState.byProject[projectId];
      if (existingProjectMap && layerId in existingProjectMap) {
        const nextProjectMap = { ...existingProjectMap };
        delete nextProjectMap[layerId];
        const nextByProject = { ...currentState.byProject };
        if (Object.keys(nextProjectMap).length === 0) {
          delete nextByProject[projectId];
        } else {
          nextByProject[projectId] = nextProjectMap;
        }
        emit({
          ...currentState,
          byProject: nextByProject,
        });
      }
      return DEFAULT_LAYER_CONFIG;
    }

    if (layerId in currentState.unscoped) {
      const nextUnscoped = { ...currentState.unscoped };
      delete nextUnscoped[layerId];
      emit({
        ...currentState,
        unscoped: nextUnscoped,
      });
    }
    return DEFAULT_LAYER_CONFIG;
  },

  saveCustomGradientPreset(
    rawName: string,
    spec: GradientFillSpec,
  ): { ok: true; preset: CustomGradientPreset } | { ok: false; error: string } {
    const result = validateAndCreateCustomGradientPreset(rawName, spec, currentState.customPresets);
    if (!result.ok) {
      return result;
    }
    emit({
      ...currentState,
      customPresets: [result.preset, ...currentState.customPresets].slice(
        0,
        MAX_CUSTOM_GRADIENT_PRESETS,
      ),
    });
    return result;
  },

  deleteCustomGradientPreset(id: string): GradientPatternStoreState {
    const next = removeCustomGradientPresetById(currentState.customPresets, id);
    if (next.length === currentState.customPresets.length) {
      return currentState;
    }
    return emit({
      ...currentState,
      customPresets: next,
    });
  },

  importCustomGradientPresets(
    rawJson: string,
  ):
    | { ok: true; addedCount: number; skippedDuplicateCount: number; invalidCount: number }
    | { ok: false; error: string } {
    const result = importCustomGradientsJson(rawJson, currentState.customPresets);
    if (!result.ok) {
      return result;
    }
    if (result.addedCount > 0) {
      emit({
        ...currentState,
        customPresets: result.presets,
      });
    }
    return {
      ok: true,
      addedCount: result.addedCount,
      skippedDuplicateCount: result.skippedDuplicateCount,
      invalidCount: result.invalidCount,
    };
  },

  hydrateFromStorage(): GradientPatternStoreState {
    return emit(readPersistedState(), false);
  },

  resetStore(options?: { readonly clearStorage?: boolean }): GradientPatternStoreState {
    if (options?.clearStorage) {
      const storage = getStorage();
      try {
        storage?.removeItem(PHOTO_GRADIENT_PATTERN_STORAGE_KEY);
      } catch {
        // ignore storage errors
      }
    }
    return emit(createEmptyStoreState(), false);
  },
};
