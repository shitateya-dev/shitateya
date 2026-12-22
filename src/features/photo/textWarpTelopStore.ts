import { useSyncExternalStore } from "react";
import {
  applyTelopStylePreset,
  createDefaultTextWarpTelopConfig,
  hasActiveTextWarpTelop,
  normalizeTextWarpTelopConfig,
  type TelopPresetId,
  type TelopShadowSpec,
  type TelopStrokeSlotId,
  type TelopStrokeSpec,
  type TextGradientFillSpec,
  type TextWarpStyle,
  type TextWarpTelopConfig,
} from "./textWarpTelopEngine";

export const PHOTO_TEXT_WARP_TELOP_STORAGE_KEY = "shitateya.photo.textWarpTelop.v1";

export interface TextWarpTelopStoreState {
  readonly byProject: Readonly<Record<string, Readonly<Record<string, TextWarpTelopConfig>>>>;
  readonly unscoped: Readonly<Record<string, TextWarpTelopConfig>>;
}

const DEFAULT_LAYER_CONFIG: TextWarpTelopConfig = Object.freeze(createDefaultTextWarpTelopConfig());

const EMPTY_LAYER_MAP: Readonly<Record<string, TextWarpTelopConfig>> = Object.freeze({});

function createEmptyStoreState(): TextWarpTelopStoreState {
  return {
    byProject: {},
    unscoped: {},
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

function readPersistedState(): TextWarpTelopStoreState {
  const storage = getStorage();
  if (!storage) return createEmptyStoreState();
  try {
    const raw = storage.getItem(PHOTO_TEXT_WARP_TELOP_STORAGE_KEY);
    if (!raw) return createEmptyStoreState();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return createEmptyStoreState();

    const record = parsed as Record<string, unknown>;
    const unscoped: Record<string, TextWarpTelopConfig> = {};
    if (record.unscoped && typeof record.unscoped === "object") {
      for (const [layerId, entry] of Object.entries(record.unscoped as Record<string, unknown>)) {
        if (!layerId) continue;
        unscoped[layerId] = normalizeTextWarpTelopConfig(entry);
      }
    }

    const byProject: Record<string, Record<string, TextWarpTelopConfig>> = {};
    if (record.byProject && typeof record.byProject === "object") {
      for (const [projectId, layerMap] of Object.entries(
        record.byProject as Record<string, unknown>,
      )) {
        if (!projectId || !layerMap || typeof layerMap !== "object") continue;
        const normalizedMap: Record<string, TextWarpTelopConfig> = {};
        for (const [layerId, entry] of Object.entries(layerMap as Record<string, unknown>)) {
          if (!layerId) continue;
          normalizedMap[layerId] = normalizeTextWarpTelopConfig(entry);
        }
        if (Object.keys(normalizedMap).length > 0) {
          byProject[projectId] = normalizedMap;
        }
      }
    }

    return { byProject, unscoped };
  } catch {
    return createEmptyStoreState();
  }
}

function persistState(state: TextWarpTelopStoreState): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      PHOTO_TEXT_WARP_TELOP_STORAGE_KEY,
      JSON.stringify({
        byProject: state.byProject,
        unscoped: state.unscoped,
      }),
    );
  } catch {
    // ストレージ制限環境ではインメモリ状態のみを維持する
  }
}

let currentState: TextWarpTelopStoreState = readPersistedState();
const listeners = new Set<() => void>();

function emit(next: TextWarpTelopStoreState, persist = true): TextWarpTelopStoreState {
  currentState = next;
  if (persist) {
    persistState(next);
  }
  for (const listener of listeners) {
    listener();
  }
  return next;
}

export function getTextWarpTelopState(): TextWarpTelopStoreState {
  return currentState;
}

export function subscribeTextWarpTelopState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTextWarpTelopState(): TextWarpTelopStoreState {
  return useSyncExternalStore(
    subscribeTextWarpTelopState,
    getTextWarpTelopState,
    getTextWarpTelopState,
  );
}

export function resolveLayerTextWarpTelop(
  state: TextWarpTelopStoreState,
  layerId: string | null | undefined,
  projectId?: string | null,
): TextWarpTelopConfig {
  if (!layerId) return DEFAULT_LAYER_CONFIG;
  if (projectId && state.byProject[projectId]?.[layerId]) {
    return state.byProject[projectId][layerId];
  }
  if (state.unscoped[layerId]) {
    return state.unscoped[layerId];
  }
  return DEFAULT_LAYER_CONFIG;
}

export function resolveProjectTextWarpTelopMap(
  state: TextWarpTelopStoreState,
  projectId?: string | null,
): Readonly<Record<string, TextWarpTelopConfig>> {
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

export function hasActiveTextWarpTelopForLayer(
  state: TextWarpTelopStoreState,
  layerId: string | null | undefined,
  projectId?: string | null,
): boolean {
  return hasActiveTextWarpTelop(resolveLayerTextWarpTelop(state, layerId, projectId));
}

function commitLayerConfig(
  layerId: string,
  config: TextWarpTelopConfig,
  projectId?: string | null,
): TextWarpTelopConfig {
  const normalized = normalizeTextWarpTelopConfig(config);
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

export const textWarpTelopActions = {
  setLayerConfig(
    layerId: string,
    config: TextWarpTelopConfig,
    projectId?: string | null,
  ): TextWarpTelopConfig {
    return commitLayerConfig(layerId, config, projectId);
  },

  applyPreset(
    layerId: string,
    presetId: TelopPresetId,
    projectId?: string | null,
  ): TextWarpTelopConfig {
    return commitLayerConfig(layerId, applyTelopStylePreset(presetId), projectId);
  },

  updateWarp(
    layerId: string,
    patch: Partial<TextWarpStyle>,
    projectId?: string | null,
  ): TextWarpTelopConfig {
    const prev = resolveLayerTextWarpTelop(currentState, layerId, projectId);
    return commitLayerConfig(
      layerId,
      {
        ...prev,
        enabled: true,
        presetId: null,
        warp: {
          ...prev.warp,
          ...patch,
        },
      },
      projectId,
    );
  },

  updateOutline(
    layerId: string,
    slotId: TelopStrokeSlotId,
    patch: Partial<Pick<TelopStrokeSpec, "enabled" | "color" | "widthPx">>,
    projectId?: string | null,
  ): TextWarpTelopConfig {
    const prev = resolveLayerTextWarpTelop(currentState, layerId, projectId);
    const nextOutlines = prev.outlines.map((stroke) =>
      stroke.id === slotId ? { ...stroke, ...patch } : stroke,
    ) as unknown as readonly [TelopStrokeSpec, TelopStrokeSpec, TelopStrokeSpec];
    return commitLayerConfig(
      layerId,
      {
        ...prev,
        enabled: true,
        presetId: null,
        outlines: nextOutlines,
      },
      projectId,
    );
  },

  updateGradientFill(
    layerId: string,
    patch: Partial<TextGradientFillSpec>,
    projectId?: string | null,
  ): TextWarpTelopConfig {
    const prev = resolveLayerTextWarpTelop(currentState, layerId, projectId);
    return commitLayerConfig(
      layerId,
      {
        ...prev,
        enabled: true,
        presetId: null,
        gradientFill: {
          ...prev.gradientFill,
          ...patch,
        },
      },
      projectId,
    );
  },

  updateShadow(
    layerId: string,
    patch: Partial<TelopShadowSpec>,
    projectId?: string | null,
  ): TextWarpTelopConfig {
    const prev = resolveLayerTextWarpTelop(currentState, layerId, projectId);
    return commitLayerConfig(
      layerId,
      {
        ...prev,
        enabled: true,
        presetId: null,
        shadow: {
          ...prev.shadow,
          ...patch,
        },
      },
      projectId,
    );
  },

  toggleEnabled(layerId: string, projectId?: string | null): TextWarpTelopConfig {
    const prev = resolveLayerTextWarpTelop(currentState, layerId, projectId);
    return commitLayerConfig(
      layerId,
      {
        ...prev,
        enabled: !prev.enabled,
      },
      projectId,
    );
  },

  resetLayerConfig(layerId: string, projectId?: string | null): TextWarpTelopConfig {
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

  hydrateFromStorage(): TextWarpTelopStoreState {
    return emit(readPersistedState(), false);
  },

  resetStore(options?: { readonly clearStorage?: boolean }): TextWarpTelopStoreState {
    if (options?.clearStorage) {
      const storage = getStorage();
      try {
        storage?.removeItem(PHOTO_TEXT_WARP_TELOP_STORAGE_KEY);
      } catch {
        // ignore storage errors
      }
    }
    return emit(createEmptyStoreState(), false);
  },
};
