import { useSyncExternalStore } from "react";
import {
  clampNormalizedPoint,
  clampNumber,
  createDefaultLayerRetouchHealState,
  createQuickDemoSpotHealStroke,
  hasActiveRetouchHeal,
  type LayerRetouchHealState,
  type NormalizedPoint,
  normalizeLayerRetouchHealState,
  normalizeRetouchStroke,
  RETOUCH_BLEND_STRENGTH_MAX,
  RETOUCH_BLEND_STRENGTH_MIN,
  RETOUCH_HARDNESS_MAX,
  RETOUCH_HARDNESS_MIN,
  RETOUCH_MAX_STROKES_PER_LAYER,
  RETOUCH_OPACITY_MAX,
  RETOUCH_OPACITY_MIN,
  RETOUCH_RADIUS_PX_MAX,
  RETOUCH_RADIUS_PX_MIN,
  type RetouchMode,
  type RetouchStroke,
} from "./retouchHealEngine";

export const PHOTO_RETOUCH_HEAL_STORAGE_KEY = "shitateya.photo.retouchHeal.v1";
const DEFAULT_PROJECT_SCOPE = "__default__";

export interface RetouchBrushParamsPatch {
  readonly radiusPx?: number;
  readonly hardness?: number;
  readonly opacity?: number;
  readonly blendStrength?: number;
  readonly aligned?: boolean;
}

export interface RetouchHealStoreState {
  /** Persisted layer retouch state keyed by `${projectId}::${layerId}` */
  readonly byKey: Readonly<Record<string, LayerRetouchHealState>>;
  /** Interactive canvas retouch paint mode (transient UI session state) */
  readonly paintActive: boolean;
  /** Next canvas click sets the clone stamp source coordinate even without Alt key */
  readonly pickingCloneSource: boolean;
  /** Last aligned clone stroke source-to-target delta (reset whenever cloneSource changes) */
  readonly alignedCloneDelta: { readonly dx: number; readonly dy: number } | null;
}

export const DEFAULT_LAYER_RETOUCH_HEAL_STATE: LayerRetouchHealState = Object.freeze(
  createDefaultLayerRetouchHealState(),
);

const EMPTY_LAYER_MAP: Readonly<Record<string, LayerRetouchHealState>> = Object.freeze({});

export function makeRetouchHealLayerKey(layerId: string, projectId?: string | null): string {
  const scope = projectId && projectId.trim().length > 0 ? projectId : DEFAULT_PROJECT_SCOPE;
  return `${scope}::${layerId}`;
}

function createEmptyStoreState(): RetouchHealStoreState {
  return {
    byKey: {},
    paintActive: false,
    pickingCloneSource: false,
    alignedCloneDelta: null,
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

function readPersistedState(): RetouchHealStoreState {
  const storage = getStorage();
  if (!storage) return createEmptyStoreState();
  try {
    const raw = storage.getItem(PHOTO_RETOUCH_HEAL_STORAGE_KEY);
    if (!raw) return createEmptyStoreState();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return createEmptyStoreState();
    const record = parsed as Record<string, unknown>;
    const rawByKey =
      record.byKey && typeof record.byKey === "object"
        ? (record.byKey as Record<string, unknown>)
        : {};
    const byKey: Record<string, LayerRetouchHealState> = {};
    for (const [key, value] of Object.entries(rawByKey)) {
      if (!key?.includes("::")) continue;
      byKey[key] = normalizeLayerRetouchHealState(value);
    }
    return {
      byKey,
      paintActive: false,
      pickingCloneSource: false,
      alignedCloneDelta: null,
    };
  } catch {
    return createEmptyStoreState();
  }
}

function persistState(state: RetouchHealStoreState): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      PHOTO_RETOUCH_HEAL_STORAGE_KEY,
      JSON.stringify({
        byKey: state.byKey,
      }),
    );
  } catch {
    // ストレージ容量制限時はインメモリ状態のみ保持する
  }
}

let currentState: RetouchHealStoreState = readPersistedState();
const listeners = new Set<() => void>();

// WeakMap cache per state object so resolveProjectRetouchHealMap returns referentially stable maps
const projectMapCache = new WeakMap<
  RetouchHealStoreState,
  Map<string, Readonly<Record<string, LayerRetouchHealState>>>
>();

function emit(next: RetouchHealStoreState, persist = true): RetouchHealStoreState {
  currentState = next;
  if (persist) {
    persistState(next);
  }
  for (const listener of listeners) {
    listener();
  }
  return next;
}

export function getRetouchHealState(): RetouchHealStoreState {
  return currentState;
}

export function subscribeRetouchHealState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRetouchHealState(): RetouchHealStoreState {
  return useSyncExternalStore(subscribeRetouchHealState, getRetouchHealState, getRetouchHealState);
}

export function resolveLayerRetouchHeal(
  state: RetouchHealStoreState,
  layerId: string | null | undefined,
  projectId?: string | null,
): LayerRetouchHealState {
  if (!layerId) return DEFAULT_LAYER_RETOUCH_HEAL_STATE;
  if (projectId) {
    const scopedKey = makeRetouchHealLayerKey(layerId, projectId);
    const scoped = state.byKey[scopedKey];
    if (scoped) return scoped;
  }
  const fallbackKey = makeRetouchHealLayerKey(layerId, null);
  return state.byKey[fallbackKey] ?? DEFAULT_LAYER_RETOUCH_HEAL_STATE;
}

export function resolveProjectRetouchHealMap(
  state: RetouchHealStoreState,
  projectId?: string | null,
): Readonly<Record<string, LayerRetouchHealState>> {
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
  const resolved: Record<string, LayerRetouchHealState> = {};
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

export function hasActiveRetouchHealForLayer(
  state: RetouchHealStoreState,
  layerId: string | null | undefined,
  projectId?: string | null,
): boolean {
  return hasActiveRetouchHeal(resolveLayerRetouchHeal(state, layerId, projectId));
}

function commitLayerState(
  layerId: string,
  nextLayerState: LayerRetouchHealState,
  projectId?: string | null,
  extra?: Partial<
    Pick<RetouchHealStoreState, "paintActive" | "pickingCloneSource" | "alignedCloneDelta">
  >,
): LayerRetouchHealState {
  const key = makeRetouchHealLayerKey(layerId, projectId);
  const normalized = normalizeLayerRetouchHealState(nextLayerState);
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

export const retouchHealActions = {
  setMode(layerId: string, mode: RetouchMode, projectId?: string | null): LayerRetouchHealState {
    const prev = resolveLayerRetouchHeal(currentState, layerId, projectId);
    return commitLayerState(
      layerId,
      {
        ...prev,
        activeMode: mode === "clone_stamp" ? "clone_stamp" : "spot_heal",
      },
      projectId,
      {
        pickingCloneSource: mode === "clone_stamp" ? currentState.pickingCloneSource : false,
      },
    );
  },

  setBrushParams(
    layerId: string,
    patch: RetouchBrushParamsPatch,
    projectId?: string | null,
  ): LayerRetouchHealState {
    const prev = resolveLayerRetouchHeal(currentState, layerId, projectId);
    return commitLayerState(
      layerId,
      {
        ...prev,
        radiusPx:
          patch.radiusPx !== undefined
            ? Math.round(
                clampNumber(
                  patch.radiusPx,
                  RETOUCH_RADIUS_PX_MIN,
                  RETOUCH_RADIUS_PX_MAX,
                  prev.radiusPx,
                ),
              )
            : prev.radiusPx,
        hardness:
          patch.hardness !== undefined
            ? Math.round(
                clampNumber(
                  patch.hardness,
                  RETOUCH_HARDNESS_MIN,
                  RETOUCH_HARDNESS_MAX,
                  prev.hardness,
                ),
              )
            : prev.hardness,
        opacity:
          patch.opacity !== undefined
            ? Math.round(
                clampNumber(patch.opacity, RETOUCH_OPACITY_MIN, RETOUCH_OPACITY_MAX, prev.opacity),
              )
            : prev.opacity,
        blendStrength:
          patch.blendStrength !== undefined
            ? Math.round(
                clampNumber(
                  patch.blendStrength,
                  RETOUCH_BLEND_STRENGTH_MIN,
                  RETOUCH_BLEND_STRENGTH_MAX,
                  prev.blendStrength,
                ),
              )
            : prev.blendStrength,
        aligned: patch.aligned !== undefined ? Boolean(patch.aligned) : prev.aligned,
      },
      projectId,
    );
  },

  setCloneSource(
    layerId: string,
    source: NormalizedPoint | null,
    projectId?: string | null,
  ): LayerRetouchHealState {
    const prev = resolveLayerRetouchHeal(currentState, layerId, projectId);
    return commitLayerState(
      layerId,
      {
        ...prev,
        cloneSource: source ? clampNormalizedPoint(source) : null,
      },
      projectId,
      {
        pickingCloneSource: false,
        alignedCloneDelta: null,
      },
    );
  },

  appendStroke(
    layerId: string,
    stroke: RetouchStroke,
    projectId?: string | null,
  ): LayerRetouchHealState {
    const normalized = normalizeRetouchStroke(stroke);
    const prev = resolveLayerRetouchHeal(currentState, layerId, projectId);
    if (!normalized) return prev;

    const nextStrokes = [...prev.strokes, normalized].slice(-RETOUCH_MAX_STROKES_PER_LAYER);
    const nextDelta =
      normalized.kind === "clone_stamp" && normalized.aligned
        ? {
            dx: normalized.source.x - normalized.targetStart.x,
            dy: normalized.source.y - normalized.targetStart.y,
          }
        : currentState.alignedCloneDelta;

    return commitLayerState(
      layerId,
      {
        ...prev,
        enabled: true,
        showBeforeOriginal: false,
        strokes: nextStrokes,
      },
      projectId,
      {
        alignedCloneDelta: nextDelta,
      },
    );
  },

  undoLastStroke(layerId: string, projectId?: string | null): LayerRetouchHealState {
    const prev = resolveLayerRetouchHeal(currentState, layerId, projectId);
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

  clearStrokes(layerId: string, projectId?: string | null): LayerRetouchHealState {
    const prev = resolveLayerRetouchHeal(currentState, layerId, projectId);
    return commitLayerState(
      layerId,
      {
        ...prev,
        strokes: [],
        showBeforeOriginal: false,
      },
      projectId,
      {
        alignedCloneDelta: null,
      },
    );
  },

  toggleEnabled(layerId: string, projectId?: string | null): LayerRetouchHealState {
    const prev = resolveLayerRetouchHeal(currentState, layerId, projectId);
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
  ): LayerRetouchHealState {
    const prev = resolveLayerRetouchHeal(currentState, layerId, projectId);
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

  setPaintActive(paintActive: boolean): RetouchHealStoreState {
    if (
      currentState.paintActive === paintActive &&
      (paintActive || !currentState.pickingCloneSource)
    ) {
      return currentState;
    }
    return emit(
      {
        ...currentState,
        paintActive,
        pickingCloneSource: paintActive ? currentState.pickingCloneSource : false,
      },
      false,
    );
  },

  togglePaintActive(): RetouchHealStoreState {
    return this.setPaintActive(!currentState.paintActive);
  },

  setPickingCloneSource(pickingCloneSource: boolean): RetouchHealStoreState {
    return emit(
      {
        ...currentState,
        paintActive: pickingCloneSource ? true : currentState.paintActive,
        pickingCloneSource,
      },
      false,
    );
  },

  applyQuickDemoHeal(layerId: string, projectId?: string | null): LayerRetouchHealState {
    const prev = resolveLayerRetouchHeal(currentState, layerId, projectId);
    const demoStroke = createQuickDemoSpotHealStroke(
      prev.radiusPx,
      prev.hardness,
      prev.opacity,
      prev.blendStrength,
    );
    return this.appendStroke(layerId, demoStroke, projectId);
  },

  reloadFromStorage(): RetouchHealStoreState {
    return emit(readPersistedState(), false);
  },

  resetAllForTests(): void {
    const storage = getStorage();
    try {
      storage?.removeItem(PHOTO_RETOUCH_HEAL_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    emit(createEmptyStoreState(), false);
  },
};
