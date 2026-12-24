/**
 * Per-project, per-layer Content-Aware Fill state store with dedicated Undo/Redo history.
 *
 * Isolates masks, parameters, preview/applied snapshots, comparison mode, and errors
 * strictly by `(projectId, layerId)` so switching layers or projects never leaks state.
 */

import { useSyncExternalStore } from "react";
import {
  type ContentAwareFillCompareMode,
  type ContentAwareFillParams,
  type ContentAwareFillRect,
  type ContentAwareFillRunStats,
  type ContentAwareFillToolMode,
  createSampleRetouchImage,
  DEFAULT_CFILL_PARAMS,
  normalizeCfillParams,
  paintCircleOnMask,
  paintRectOnMask,
} from "./contentAwareFillEngine";

export const CFILL_PREVIEW_WIDTH = 96;
export const CFILL_PREVIEW_HEIGHT = 64;
const MAX_HISTORY_ENTRIES = 40;

export interface ContentAwareFillHistorySnapshot {
  readonly fillMask: Uint8Array;
  readonly exclusionMask: Uint8Array;
  readonly params: ContentAwareFillParams;
  readonly resultRgba: Uint8ClampedArray | null;
  readonly resultStats: ContentAwareFillRunStats | null;
  readonly applied: boolean;
}

export interface ContentAwareFillLayerState {
  readonly width: number;
  readonly height: number;
  readonly sourceRgba: Uint8ClampedArray;
  readonly fillMask: Uint8Array;
  readonly exclusionMask: Uint8Array;
  readonly params: ContentAwareFillParams;
  readonly toolMode: ContentAwareFillToolMode;
  readonly compareMode: ContentAwareFillCompareMode;
  readonly splitPositionPct: number;
  readonly resultRgba: Uint8ClampedArray | null;
  readonly resultStats: ContentAwareFillRunStats | null;
  readonly applied: boolean;
  readonly error: string | null;
  readonly undoStack: readonly ContentAwareFillHistorySnapshot[];
  readonly redoStack: readonly ContentAwareFillHistorySnapshot[];
}

function makeLayerKey(projectId: string | null, layerId: string | null): string {
  return `${projectId ?? "__no_project__"}::${layerId ?? "__no_layer__"}`;
}

function cloneSnapshot(state: ContentAwareFillLayerState): ContentAwareFillHistorySnapshot {
  return {
    fillMask: new Uint8Array(state.fillMask),
    exclusionMask: new Uint8Array(state.exclusionMask),
    params: { ...state.params },
    resultRgba: state.resultRgba ? new Uint8ClampedArray(state.resultRgba) : null,
    resultStats: state.resultStats ? { ...state.resultStats } : null,
    applied: state.applied,
  };
}

function createInitialLayerState(
  width = CFILL_PREVIEW_WIDTH,
  height = CFILL_PREVIEW_HEIGHT,
): ContentAwareFillLayerState {
  const pixelCount = width * height;
  return {
    width,
    height,
    sourceRgba: createSampleRetouchImage(width, height),
    fillMask: new Uint8Array(pixelCount),
    exclusionMask: new Uint8Array(pixelCount),
    params: { ...DEFAULT_CFILL_PARAMS },
    toolMode: "fill",
    compareMode: "result",
    splitPositionPct: 50,
    resultRgba: null,
    resultStats: null,
    applied: false,
    error: null,
    undoStack: [],
    redoStack: [],
  };
}

function pushUndo(
  current: ContentAwareFillLayerState,
  next: Partial<ContentAwareFillLayerState>,
): ContentAwareFillLayerState {
  const undoStack = [...current.undoStack, cloneSnapshot(current)].slice(-MAX_HISTORY_ENTRIES);
  return {
    ...current,
    ...next,
    undoStack,
    redoStack: [],
  };
}

const layerStates = new Map<string, ContentAwareFillLayerState>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function getOrCreate(projectId: string | null, layerId: string | null): ContentAwareFillLayerState {
  const key = makeLayerKey(projectId, layerId);
  let state = layerStates.get(key);
  if (!state) {
    state = createInitialLayerState();
    layerStates.set(key, state);
  }
  return state;
}

function setState(
  projectId: string | null,
  layerId: string | null,
  next: ContentAwareFillLayerState,
): void {
  layerStates.set(makeLayerKey(projectId, layerId), next);
  emit();
}

export function getContentAwareFillLayerState(
  projectId: string | null,
  layerId: string | null,
): ContentAwareFillLayerState {
  return getOrCreate(projectId, layerId);
}

export const contentAwareFillActions = {
  resetAll(): void {
    layerStates.clear();
    emit();
  },

  setSourceImage(
    projectId: string | null,
    layerId: string | null,
    sourceRgba: Uint8ClampedArray,
    width: number,
    height: number,
  ): void {
    if (width <= 0 || height <= 0 || sourceRgba.length !== width * height * 4) return;
    const pixelCount = width * height;
    const current = getOrCreate(projectId, layerId);
    setState(projectId, layerId, {
      ...current,
      width,
      height,
      sourceRgba: new Uint8ClampedArray(sourceRgba),
      fillMask: new Uint8Array(pixelCount),
      exclusionMask: new Uint8Array(pixelCount),
      resultRgba: null,
      resultStats: null,
      applied: false,
      error: null,
      undoStack: [],
      redoStack: [],
    });
  },

  setToolMode(
    projectId: string | null,
    layerId: string | null,
    toolMode: ContentAwareFillToolMode,
  ): void {
    const current = getOrCreate(projectId, layerId);
    if (current.toolMode === toolMode) return;
    setState(projectId, layerId, { ...current, toolMode });
  },

  setCompareMode(
    projectId: string | null,
    layerId: string | null,
    compareMode: ContentAwareFillCompareMode,
  ): void {
    const current = getOrCreate(projectId, layerId);
    if (current.compareMode === compareMode) return;
    setState(projectId, layerId, { ...current, compareMode });
  },

  setSplitPositionPct(projectId: string | null, layerId: string | null, pct: number): void {
    const current = getOrCreate(projectId, layerId);
    const clamped = Number.isFinite(pct) ? Math.max(0, Math.min(100, Math.round(pct))) : 50;
    if (current.splitPositionPct === clamped) return;
    setState(projectId, layerId, { ...current, splitPositionPct: clamped });
  },

  updateParams(
    projectId: string | null,
    layerId: string | null,
    patch: Partial<ContentAwareFillParams>,
  ): void {
    const current = getOrCreate(projectId, layerId);
    const nextParams = normalizeCfillParams(patch, current.params);
    setState(projectId, layerId, pushUndo(current, { params: nextParams, error: null }));
  },

  paintAt(
    projectId: string | null,
    layerId: string | null,
    x: number,
    y: number,
    overrideMode?: ContentAwareFillToolMode,
    options?: { readonly recordUndo?: boolean },
  ): void {
    const current = getOrCreate(projectId, layerId);
    const mode = overrideMode ?? current.toolMode;
    if (mode === "none") return;
    const recordUndo = options?.recordUndo ?? true;
    const radius = current.params.brushRadiusPx;
    const applyPatch = (patch: Partial<ContentAwareFillLayerState>) =>
      recordUndo ? pushUndo(current, patch) : { ...current, ...patch };
    if (mode === "fill") {
      setState(
        projectId,
        layerId,
        applyPatch({
          fillMask: paintCircleOnMask(
            current.fillMask,
            current.width,
            current.height,
            x,
            y,
            radius,
            255,
          ),
          error: null,
        }),
      );
    } else if (mode === "exclude") {
      setState(
        projectId,
        layerId,
        applyPatch({
          exclusionMask: paintCircleOnMask(
            current.exclusionMask,
            current.width,
            current.height,
            x,
            y,
            radius,
            255,
          ),
          error: null,
        }),
      );
    } else {
      setState(
        projectId,
        layerId,
        applyPatch({
          fillMask: paintCircleOnMask(
            current.fillMask,
            current.width,
            current.height,
            x,
            y,
            radius,
            0,
          ),
          exclusionMask: paintCircleOnMask(
            current.exclusionMask,
            current.width,
            current.height,
            x,
            y,
            radius,
            0,
          ),
          error: null,
        }),
      );
    }
  },

  addRect(
    projectId: string | null,
    layerId: string | null,
    target: "fill" | "exclude",
    rect: ContentAwareFillRect,
  ): { ok: true } | { ok: false; error: string } {
    const current = getOrCreate(projectId, layerId);
    const baseMask = target === "fill" ? current.fillMask : current.exclusionMask;
    const painted = paintRectOnMask(baseMask, current.width, current.height, rect, 255);
    if (!painted.ok) {
      setState(projectId, layerId, { ...current, error: painted.error });
      return painted;
    }
    setState(
      projectId,
      layerId,
      pushUndo(
        current,
        target === "fill"
          ? { fillMask: painted.mask, error: null }
          : { exclusionMask: painted.mask, error: null },
      ),
    );
    return { ok: true };
  },

  clearMasks(projectId: string | null, layerId: string | null): void {
    const current = getOrCreate(projectId, layerId);
    const pixelCount = current.width * current.height;
    setState(
      projectId,
      layerId,
      pushUndo(current, {
        fillMask: new Uint8Array(pixelCount),
        exclusionMask: new Uint8Array(pixelCount),
        resultRgba: null,
        resultStats: null,
        applied: false,
        error: null,
      }),
    );
  },

  commitResult(
    projectId: string | null,
    layerId: string | null,
    rgba: Uint8ClampedArray,
    stats: ContentAwareFillRunStats,
    applied: boolean,
  ): void {
    const current = getOrCreate(projectId, layerId);
    setState(
      projectId,
      layerId,
      pushUndo(current, {
        resultRgba: new Uint8ClampedArray(rgba),
        resultStats: { ...stats },
        applied,
        error: null,
      }),
    );
  },

  setError(projectId: string | null, layerId: string | null, error: string | null): void {
    const current = getOrCreate(projectId, layerId);
    if (current.error === error) return;
    setState(projectId, layerId, { ...current, error });
  },

  resetParams(projectId: string | null, layerId: string | null): void {
    const current = getOrCreate(projectId, layerId);
    setState(
      projectId,
      layerId,
      pushUndo(current, {
        params: { ...DEFAULT_CFILL_PARAMS },
        error: null,
      }),
    );
  },

  undo(projectId: string | null, layerId: string | null): boolean {
    const current = getOrCreate(projectId, layerId);
    if (current.undoStack.length === 0) return false;
    const prev = current.undoStack[current.undoStack.length - 1];
    const nextUndo = current.undoStack.slice(0, -1);
    const nextRedo = [...current.redoStack, cloneSnapshot(current)].slice(-MAX_HISTORY_ENTRIES);
    setState(projectId, layerId, {
      ...current,
      fillMask: new Uint8Array(prev.fillMask),
      exclusionMask: new Uint8Array(prev.exclusionMask),
      params: { ...prev.params },
      resultRgba: prev.resultRgba ? new Uint8ClampedArray(prev.resultRgba) : null,
      resultStats: prev.resultStats ? { ...prev.resultStats } : null,
      applied: prev.applied,
      error: null,
      undoStack: nextUndo,
      redoStack: nextRedo,
    });
    return true;
  },

  redo(projectId: string | null, layerId: string | null): boolean {
    const current = getOrCreate(projectId, layerId);
    if (current.redoStack.length === 0) return false;
    const nextSnap = current.redoStack[current.redoStack.length - 1];
    const nextRedo = current.redoStack.slice(0, -1);
    const nextUndo = [...current.undoStack, cloneSnapshot(current)].slice(-MAX_HISTORY_ENTRIES);
    setState(projectId, layerId, {
      ...current,
      fillMask: new Uint8Array(nextSnap.fillMask),
      exclusionMask: new Uint8Array(nextSnap.exclusionMask),
      params: { ...nextSnap.params },
      resultRgba: nextSnap.resultRgba ? new Uint8ClampedArray(nextSnap.resultRgba) : null,
      resultStats: nextSnap.resultStats ? { ...nextSnap.resultStats } : null,
      applied: nextSnap.applied,
      error: null,
      undoStack: nextUndo,
      redoStack: nextRedo,
    });
    return true;
  },
};

export function useContentAwareFillLayerState(
  projectId: string | null,
  layerId: string | null,
): ContentAwareFillLayerState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => getOrCreate(projectId, layerId),
    () => getOrCreate(projectId, layerId),
  );
}
