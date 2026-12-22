import { useSyncExternalStore } from "react";
import {
  clampPhotoDetailNumber,
  createDefaultPhotoDetailDehazeSpec,
  createPhotoDetailSpecFromPreset,
  hasActivePhotoDetailDehaze,
  isPhotoDetailPresetId,
  normalizePhotoDetailDehazeSpec,
  PHOTO_DETAIL_CHROMA_NR_MAX,
  PHOTO_DETAIL_CHROMA_NR_MIN,
  PHOTO_DETAIL_CLARITY_MAX,
  PHOTO_DETAIL_CLARITY_MIN,
  PHOTO_DETAIL_DEHAZE_MAX,
  PHOTO_DETAIL_DEHAZE_MIN,
  PHOTO_DETAIL_LUMA_NR_MAX,
  PHOTO_DETAIL_LUMA_NR_MIN,
  PHOTO_DETAIL_SHARPEN_AMOUNT_MAX,
  PHOTO_DETAIL_SHARPEN_AMOUNT_MIN,
  PHOTO_DETAIL_SHARPEN_RADIUS_MAX,
  PHOTO_DETAIL_SHARPEN_RADIUS_MIN,
  PHOTO_DETAIL_SHARPEN_THRESHOLD_MAX,
  PHOTO_DETAIL_SHARPEN_THRESHOLD_MIN,
  PHOTO_DETAIL_TEXTURE_MAX,
  PHOTO_DETAIL_TEXTURE_MIN,
  type PhotoDetailDehazeSpec,
  type PhotoDetailPresetId,
} from "./photoDetailDehazeEngine";

export const PHOTO_DETAIL_DEHAZE_STORAGE_KEY = "shitateya.photo.detailDehaze.v1";
const DEFAULT_PROJECT_SCOPE = "__default__";

export interface PhotoDetailDehazeParamsPatch {
  readonly clarity?: number;
  readonly texture?: number;
  readonly dehaze?: number;
  readonly sharpenAmount?: number;
  readonly sharpenRadius?: number;
  readonly sharpenThreshold?: number;
  readonly lumaNoiseReduction?: number;
  readonly chromaNoiseReduction?: number;
}

export interface PhotoDetailDehazeStoreState {
  /** Persisted layer detail/dehaze specs keyed by `${projectId}::${layerId}` */
  readonly byKey: Readonly<Record<string, PhotoDetailDehazeSpec>>;
}

export const DEFAULT_PHOTO_DETAIL_DEHAZE_SPEC: PhotoDetailDehazeSpec = Object.freeze(
  createDefaultPhotoDetailDehazeSpec(),
);

const EMPTY_LAYER_MAP: Readonly<Record<string, PhotoDetailDehazeSpec>> = Object.freeze({});

export function makePhotoDetailDehazeLayerKey(layerId: string, projectId?: string | null): string {
  const scope = projectId && projectId.trim().length > 0 ? projectId : DEFAULT_PROJECT_SCOPE;
  return `${scope}::${layerId}`;
}

function createEmptyStoreState(): PhotoDetailDehazeStoreState {
  return {
    byKey: {},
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

function readPersistedState(): PhotoDetailDehazeStoreState {
  const storage = getStorage();
  if (!storage) return createEmptyStoreState();
  try {
    const raw = storage.getItem(PHOTO_DETAIL_DEHAZE_STORAGE_KEY);
    if (!raw) return createEmptyStoreState();
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return createEmptyStoreState();
    const record = parsed as Record<string, unknown>;
    const rawByKey =
      record.byKey && typeof record.byKey === "object"
        ? (record.byKey as Record<string, unknown>)
        : {};
    const byKey: Record<string, PhotoDetailDehazeSpec> = {};
    for (const [key, value] of Object.entries(rawByKey)) {
      if (!key?.includes("::")) continue;
      byKey[key] = normalizePhotoDetailDehazeSpec(value);
    }
    return { byKey };
  } catch {
    return createEmptyStoreState();
  }
}

function persistState(state: PhotoDetailDehazeStoreState): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      PHOTO_DETAIL_DEHAZE_STORAGE_KEY,
      JSON.stringify({
        byKey: state.byKey,
      }),
    );
  } catch {
    // ストレージ容量制限時はインメモリ状態のみ保持する
  }
}

let currentState: PhotoDetailDehazeStoreState = readPersistedState();
const listeners = new Set<() => void>();

// WeakMap cache per state snapshot so resolveProjectPhotoDetailDehazeMap is referentially stable
const projectMapCache = new WeakMap<
  PhotoDetailDehazeStoreState,
  Map<string, Readonly<Record<string, PhotoDetailDehazeSpec>>>
>();

function emit(next: PhotoDetailDehazeStoreState, persist = true): PhotoDetailDehazeStoreState {
  currentState = next;
  if (persist) {
    persistState(next);
  }
  for (const listener of listeners) {
    listener();
  }
  return next;
}

export function getPhotoDetailDehazeState(): PhotoDetailDehazeStoreState {
  return currentState;
}

export function subscribePhotoDetailDehazeState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePhotoDetailDehazeState(): PhotoDetailDehazeStoreState {
  return useSyncExternalStore(
    subscribePhotoDetailDehazeState,
    getPhotoDetailDehazeState,
    getPhotoDetailDehazeState,
  );
}

export function resolveLayerPhotoDetailDehaze(
  state: PhotoDetailDehazeStoreState,
  layerId: string | null | undefined,
  projectId?: string | null,
): PhotoDetailDehazeSpec {
  if (!layerId) return DEFAULT_PHOTO_DETAIL_DEHAZE_SPEC;
  if (projectId) {
    const scopedKey = makePhotoDetailDehazeLayerKey(layerId, projectId);
    const scoped = state.byKey[scopedKey];
    if (scoped) return scoped;
  }
  const fallbackKey = makePhotoDetailDehazeLayerKey(layerId, null);
  return state.byKey[fallbackKey] ?? DEFAULT_PHOTO_DETAIL_DEHAZE_SPEC;
}

export function resolveProjectPhotoDetailDehazeMap(
  state: PhotoDetailDehazeStoreState,
  projectId?: string | null,
): Readonly<Record<string, PhotoDetailDehazeSpec>> {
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
  const resolved: Record<string, PhotoDetailDehazeSpec> = {};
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

export function hasActivePhotoDetailDehazeForLayer(
  state: PhotoDetailDehazeStoreState,
  layerId: string | null | undefined,
  projectId?: string | null,
): boolean {
  return hasActivePhotoDetailDehaze(resolveLayerPhotoDetailDehaze(state, layerId, projectId));
}

function commitLayerSpec(
  layerId: string,
  nextSpec: PhotoDetailDehazeSpec,
  projectId?: string | null,
): PhotoDetailDehazeSpec {
  const key = makePhotoDetailDehazeLayerKey(layerId, projectId);
  const normalized = normalizePhotoDetailDehazeSpec(nextSpec);
  emit({
    ...currentState,
    byKey: {
      ...currentState.byKey,
      [key]: normalized,
    },
  });
  return normalized;
}

export const photoDetailDehazeActions = {
  updateParams(
    layerId: string,
    patch: PhotoDetailDehazeParamsPatch,
    projectId?: string | null,
  ): PhotoDetailDehazeSpec {
    const prev = resolveLayerPhotoDetailDehaze(currentState, layerId, projectId);
    return commitLayerSpec(
      layerId,
      {
        ...prev,
        enabled: true,
        presetId: "custom",
        showBeforeOriginal: false,
        clarity:
          patch.clarity !== undefined
            ? Math.round(
                clampPhotoDetailNumber(
                  patch.clarity,
                  PHOTO_DETAIL_CLARITY_MIN,
                  PHOTO_DETAIL_CLARITY_MAX,
                  prev.clarity,
                ),
              )
            : prev.clarity,
        texture:
          patch.texture !== undefined
            ? Math.round(
                clampPhotoDetailNumber(
                  patch.texture,
                  PHOTO_DETAIL_TEXTURE_MIN,
                  PHOTO_DETAIL_TEXTURE_MAX,
                  prev.texture,
                ),
              )
            : prev.texture,
        dehaze:
          patch.dehaze !== undefined
            ? Math.round(
                clampPhotoDetailNumber(
                  patch.dehaze,
                  PHOTO_DETAIL_DEHAZE_MIN,
                  PHOTO_DETAIL_DEHAZE_MAX,
                  prev.dehaze,
                ),
              )
            : prev.dehaze,
        sharpenAmount:
          patch.sharpenAmount !== undefined
            ? Math.round(
                clampPhotoDetailNumber(
                  patch.sharpenAmount,
                  PHOTO_DETAIL_SHARPEN_AMOUNT_MIN,
                  PHOTO_DETAIL_SHARPEN_AMOUNT_MAX,
                  prev.sharpenAmount,
                ),
              )
            : prev.sharpenAmount,
        sharpenRadius:
          patch.sharpenRadius !== undefined
            ? Math.round(
                clampPhotoDetailNumber(
                  patch.sharpenRadius,
                  PHOTO_DETAIL_SHARPEN_RADIUS_MIN,
                  PHOTO_DETAIL_SHARPEN_RADIUS_MAX,
                  prev.sharpenRadius,
                ) * 10,
              ) / 10
            : prev.sharpenRadius,
        sharpenThreshold:
          patch.sharpenThreshold !== undefined
            ? Math.round(
                clampPhotoDetailNumber(
                  patch.sharpenThreshold,
                  PHOTO_DETAIL_SHARPEN_THRESHOLD_MIN,
                  PHOTO_DETAIL_SHARPEN_THRESHOLD_MAX,
                  prev.sharpenThreshold,
                ),
              )
            : prev.sharpenThreshold,
        lumaNoiseReduction:
          patch.lumaNoiseReduction !== undefined
            ? Math.round(
                clampPhotoDetailNumber(
                  patch.lumaNoiseReduction,
                  PHOTO_DETAIL_LUMA_NR_MIN,
                  PHOTO_DETAIL_LUMA_NR_MAX,
                  prev.lumaNoiseReduction,
                ),
              )
            : prev.lumaNoiseReduction,
        chromaNoiseReduction:
          patch.chromaNoiseReduction !== undefined
            ? Math.round(
                clampPhotoDetailNumber(
                  patch.chromaNoiseReduction,
                  PHOTO_DETAIL_CHROMA_NR_MIN,
                  PHOTO_DETAIL_CHROMA_NR_MAX,
                  prev.chromaNoiseReduction,
                ),
              )
            : prev.chromaNoiseReduction,
      },
      projectId,
    );
  },

  applyPreset(
    layerId: string,
    presetId: PhotoDetailPresetId,
    projectId?: string | null,
  ): PhotoDetailDehazeSpec {
    if (!isPhotoDetailPresetId(presetId)) {
      return resolveLayerPhotoDetailDehaze(currentState, layerId, projectId);
    }
    return commitLayerSpec(layerId, createPhotoDetailSpecFromPreset(presetId), projectId);
  },

  toggleEnabled(layerId: string, projectId?: string | null): PhotoDetailDehazeSpec {
    const prev = resolveLayerPhotoDetailDehaze(currentState, layerId, projectId);
    return commitLayerSpec(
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
  ): PhotoDetailDehazeSpec {
    const prev = resolveLayerPhotoDetailDehaze(currentState, layerId, projectId);
    if (prev.showBeforeOriginal === showBeforeOriginal) return prev;
    return commitLayerSpec(
      layerId,
      {
        ...prev,
        showBeforeOriginal,
      },
      projectId,
    );
  },

  reset(layerId: string, projectId?: string | null): PhotoDetailDehazeSpec {
    return commitLayerSpec(layerId, createDefaultPhotoDetailDehazeSpec(), projectId);
  },

  reloadFromStorage(): PhotoDetailDehazeStoreState {
    return emit(readPersistedState(), false);
  },

  resetAllForTests(): void {
    const storage = getStorage();
    try {
      storage?.removeItem(PHOTO_DETAIL_DEHAZE_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    emit(createEmptyStoreState(), false);
  },
};
