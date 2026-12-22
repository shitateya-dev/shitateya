import { useSyncExternalStore } from "react";
import {
  clampDodgeBurnNumber,
  createDefaultLayerDodgeBurnState,
  DODGE_BURN_EXPOSURE_MAX,
  DODGE_BURN_EXPOSURE_MIN,
  DODGE_BURN_HARDNESS_MAX,
  DODGE_BURN_HARDNESS_MIN,
  DODGE_BURN_MAX_STROKES_PER_LAYER,
  DODGE_BURN_RADIUS_PX_MAX,
  DODGE_BURN_RADIUS_PX_MIN,
  type DodgeBurnStroke,
  type DodgeBurnToolMode,
  hasActiveDodgeBurn,
  isDodgeBurnToolMode,
  isTonalRangeTarget,
  type LayerDodgeBurnState,
  normalizeDodgeBurnStroke,
  normalizeLayerDodgeBurnState,
  type TonalRangeTarget,
} from "./dodgeBurnEngine";
import { retouchHealActions } from "./retouchHealStore";

export const PHOTO_DODGE_BURN_STORAGE_KEY = "shitateya.photo.dodgeBurn.v1";
const DEFAULT_PROJECT_SCOPE = "__default__";

export interface DodgeBurnBrushParamsPatch {
  readonly exposurePct?: number;
  readonly radiusPx?: number;
  readonly hardness?: number;
  readonly protectTones?: boolean;
}

export interface DodgeBurnStoreState {
  /** Persisted layer dodge/burn/sponge state keyed by `${projectId}::${layerId}` */
  readonly byKey: Readonly<Record<string, LayerDodgeBurnState>>;
  /** Interactive canvas dodge/burn paint mode (transient UI session state) */
  readonly paintActive: boolean;
}

export const DEFAULT_LAYER_DODGE_BURN_STATE: LayerDodgeBurnState = Object.freeze(
  createDefaultLayerDodgeBurnState(),
);

const EMPTY_LAYER_MAP: Readonly<Record<string, LayerDodgeBurnState>> = Object.freeze({});

export function makeDodgeBurnLayerKey(layerId: string, projectId?: string | null): string {
  const scope = projectId && projectId.trim().length > 0 ? projectId : DEFAULT_PROJECT_SCOPE;
  return `${scope}::${layerId}`;
}

function createEmptyStoreState(): DodgeBurnStoreState {
  return {
    byKey: {},
    paintActive: false,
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

function readPersistedState(): DodgeBurnStoreState {
  const storage = getStorage();
  if (!storage) return createEmptyStoreState();
  try {
    const raw = storage.getItem(PHOTO_DODGE_BURN_STORAGE_KEY);
    if (!raw) return createEmptyStoreState();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return createEmptyStoreState();
    const record = parsed as Record<string, unknown>;
    const rawByKey =
      record.byKey && typeof record.byKey === "object"
        ? (record.byKey as Record<string, unknown>)
        : {};
    const byKey: Record<string, LayerDodgeBurnState> = {};
    for (const [key, value] of Object.entries(rawByKey)) {
      if (!key?.includes("::")) continue;
      byKey[key] = normalizeLayerDodgeBurnState(value);
    }
    return {
      byKey,
      paintActive: false,
    };
  } catch {
    return createEmptyStoreState();
  }
}

function persistState(state: DodgeBurnStoreState): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      PHOTO_DODGE_BURN_STORAGE_KEY,
      JSON.stringify({
        byKey: state.byKey,
      }),
    );
  } catch {
    // ストレージ容量制限時はインメモリ状態のみ保持する
  }
}

let currentState: DodgeBurnStoreState = readPersistedState();
const listeners = new Set<() => void>();

// WeakMap cache per state object so resolveProjectDodgeBurnMap returns referentially stable maps
const projectMapCache = new WeakMap<
  DodgeBurnStoreState,
  Map<string, Readonly<Record<string, LayerDodgeBurnState>>>
>();

function emit(next: DodgeBurnStoreState, persist = true): DodgeBurnStoreState {
  currentState = next;
  if (persist) {
    persistState(next);
  }
  for (const listener of listeners) {
    listener();
  }
  return next;
}

export function getDodgeBurnState(): DodgeBurnStoreState {
  return currentState;
}

export function subscribeDodgeBurnState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDodgeBurnState(): DodgeBurnStoreState {
  return useSyncExternalStore(subscribeDodgeBurnState, getDodgeBurnState, getDodgeBurnState);
}

export function resolveLayerDodgeBurn(
  state: DodgeBurnStoreState,
  layerId: string | null | undefined,
  projectId?: string | null,
): LayerDodgeBurnState {
  if (!layerId) return DEFAULT_LAYER_DODGE_BURN_STATE;
  if (projectId) {
    const scopedKey = makeDodgeBurnLayerKey(layerId, projectId);
    const scoped = state.byKey[scopedKey];
    if (scoped) return scoped;
  }
  const fallbackKey = makeDodgeBurnLayerKey(layerId, null);
  return state.byKey[fallbackKey] ?? DEFAULT_LAYER_DODGE_BURN_STATE;
}

export function resolveProjectDodgeBurnMap(
  state: DodgeBurnStoreState,
  projectId?: string | null,
): Readonly<Record<string, LayerDodgeBurnState>> {
  const scopeKey = projectId && projectId.trim().length > 0 ? projectId : DEFAULT_PROJECT_SCOPE;
  let perState = projectMapCache.get(state);
  if (!perState) {
    perState = new Map();
    projectMapCache.set(state, perState);
  }
  const cached = perState.get(scopeKey);
  if (cached) return cached;

  const defaultPrefix = `${DEFAULT_PROJECT_SCOPE}::`;
  const scopedPrefix = scopeKey !== DEFAULT_PROJECT_SCOPE ? `${scopeKey}::` : null;
  const resolved: Record<string, LayerDodgeBurnState> = {};
  let count = 0;

  for (const [key, value] of Object.entries(state.byKey)) {
    if (key.startsWith(defaultPrefix)) {
      const layerId = key.slice(defaultPrefix.length);
      if (layerId) {
        resolved[layerId] = value;
        count += 1;
      }
    }
  }
  if (scopedPrefix) {
    for (const [key, value] of Object.entries(state.byKey)) {
      if (key.startsWith(scopedPrefix)) {
        const layerId = key.slice(scopedPrefix.length);
        if (layerId) {
          resolved[layerId] = value;
          count += 1;
        }
      }
    }
  }

  const result = count === 0 ? EMPTY_LAYER_MAP : Object.freeze(resolved);
  perState.set(scopeKey, result);
  return result;
}

export function hasActiveDodgeBurnForLayer(
  state: DodgeBurnStoreState,
  layerId: string | null | undefined,
  projectId?: string | null,
): boolean {
  return hasActiveDodgeBurn(resolveLayerDodgeBurn(state, layerId, projectId));
}

function commitLayerState(
  layerId: string,
  nextLayerState: LayerDodgeBurnState,
  projectId?: string | null,
  extra?: Partial<Pick<DodgeBurnStoreState, "paintActive">>,
): LayerDodgeBurnState {
  const key = makeDodgeBurnLayerKey(layerId, projectId);
  const normalized = normalizeLayerDodgeBurnState(nextLayerState);
  emit({
    ...currentState,
    ...extra,
    byKey: {
      ...currentState.byKey,
      [key]: normalized,
    },
  });
  return normalized;
}

export const dodgeBurnActions = {
  setMode(
    layerId: string,
    mode: DodgeBurnToolMode,
    projectId?: string | null,
  ): LayerDodgeBurnState {
    const prev = resolveLayerDodgeBurn(currentState, layerId, projectId);
    return commitLayerState(
      layerId,
      {
        ...prev,
        mode: isDodgeBurnToolMode(mode) ? mode : prev.mode,
      },
      projectId,
    );
  },

  setRange(
    layerId: string,
    range: TonalRangeTarget,
    projectId?: string | null,
  ): LayerDodgeBurnState {
    const prev = resolveLayerDodgeBurn(currentState, layerId, projectId);
    return commitLayerState(
      layerId,
      {
        ...prev,
        range: isTonalRangeTarget(range) ? range : prev.range,
      },
      projectId,
    );
  },

  setBrushParams(
    layerId: string,
    patch: DodgeBurnBrushParamsPatch,
    projectId?: string | null,
  ): LayerDodgeBurnState {
    const prev = resolveLayerDodgeBurn(currentState, layerId, projectId);
    return commitLayerState(
      layerId,
      {
        ...prev,
        exposurePct:
          patch.exposurePct !== undefined
            ? Math.round(
                clampDodgeBurnNumber(
                  patch.exposurePct,
                  DODGE_BURN_EXPOSURE_MIN,
                  DODGE_BURN_EXPOSURE_MAX,
                  prev.exposurePct,
                ),
              )
            : prev.exposurePct,
        radiusPx:
          patch.radiusPx !== undefined
            ? Math.round(
                clampDodgeBurnNumber(
                  patch.radiusPx,
                  DODGE_BURN_RADIUS_PX_MIN,
                  DODGE_BURN_RADIUS_PX_MAX,
                  prev.radiusPx,
                ),
              )
            : prev.radiusPx,
        hardness:
          patch.hardness !== undefined
            ? Math.round(
                clampDodgeBurnNumber(
                  patch.hardness,
                  DODGE_BURN_HARDNESS_MIN,
                  DODGE_BURN_HARDNESS_MAX,
                  prev.hardness,
                ),
              )
            : prev.hardness,
        protectTones:
          patch.protectTones !== undefined ? Boolean(patch.protectTones) : prev.protectTones,
      },
      projectId,
    );
  },

  setPaintActive(paintActive: boolean): DodgeBurnStoreState {
    if (paintActive) {
      // Automatically disable competing RetouchHeal paint mode so canvas brushes never collide
      retouchHealActions.setPaintActive(false);
    }
    if (currentState.paintActive === paintActive) {
      return currentState;
    }
    return emit(
      {
        ...currentState,
        paintActive,
      },
      false,
    );
  },

  togglePaintActive(): DodgeBurnStoreState {
    return this.setPaintActive(!currentState.paintActive);
  },

  appendStroke(
    layerId: string,
    stroke: DodgeBurnStroke,
    projectId?: string | null,
  ): LayerDodgeBurnState {
    const normalized = normalizeDodgeBurnStroke(stroke);
    const prev = resolveLayerDodgeBurn(currentState, layerId, projectId);
    if (!normalized) return prev;

    const nextStrokes = [...prev.strokes, normalized].slice(-DODGE_BURN_MAX_STROKES_PER_LAYER);
    return commitLayerState(
      layerId,
      {
        ...prev,
        enabled: true,
        showBeforeOriginal: false,
        strokes: nextStrokes,
      },
      projectId,
    );
  },

  undoLastStroke(layerId: string, projectId?: string | null): LayerDodgeBurnState {
    const prev = resolveLayerDodgeBurn(currentState, layerId, projectId);
    if (prev.strokes.length === 0) return prev;
    return commitLayerState(
      layerId,
      {
        ...prev,
        strokes: prev.strokes.slice(0, -1),
      },
      projectId,
    );
  },

  clearStrokes(layerId: string, projectId?: string | null): LayerDodgeBurnState {
    const prev = resolveLayerDodgeBurn(currentState, layerId, projectId);
    return commitLayerState(
      layerId,
      {
        ...prev,
        strokes: [],
        showBeforeOriginal: false,
      },
      projectId,
    );
  },

  toggleEnabled(layerId: string, projectId?: string | null): LayerDodgeBurnState {
    const prev = resolveLayerDodgeBurn(currentState, layerId, projectId);
    return commitLayerState(
      layerId,
      {
        ...prev,
        enabled: !prev.enabled,
      },
      projectId,
    );
  },

  setShowBeforeOriginal(
    layerId: string,
    showBeforeOriginal: boolean,
    projectId?: string | null,
  ): LayerDodgeBurnState {
    const prev = resolveLayerDodgeBurn(currentState, layerId, projectId);
    if (prev.showBeforeOriginal === showBeforeOriginal) return prev;
    return commitLayerState(
      layerId,
      {
        ...prev,
        showBeforeOriginal,
      },
      projectId,
    );
  },

  reloadFromStorage(): DodgeBurnStoreState {
    return emit(readPersistedState(), false);
  },

  resetAllForTests(): void {
    const storage = getStorage();
    try {
      storage?.removeItem(PHOTO_DODGE_BURN_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    emit(createEmptyStoreState(), false);
  },
};
