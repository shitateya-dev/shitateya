import { useSyncExternalStore } from "react";
import {
  buildImageSequenceFromPaths,
  clampImageSequenceHoldFrames,
  clampImageSequenceLoopCount,
  type ImageSequenceGapPolicy,
  type ImageSequenceHoldFrames,
  type ImageSequenceSpec,
  planTransparentPngSequenceExport,
  replaceSequenceFrame,
  updateSequenceGapPolicy,
  updateSequenceTiming,
} from "./imageSequenceEngine";

export const IMAGE_SEQUENCE_TIMING_STORAGE_KEY = "shitateya.timeline.imageSequenceTiming.v1";

interface PersistedSequenceTiming {
  holdFrames: ImageSequenceHoldFrames;
  reverse: boolean;
  loopCount: number;
}

let memoryTimingMap: Record<string, PersistedSequenceTiming> = {};

function getTimingStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined" || !("localStorage" in globalThis)) {
      return null;
    }
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readTimingMap(): Record<string, PersistedSequenceTiming> {
  const storage = getTimingStorage();
  if (!storage) return { ...memoryTimingMap };
  try {
    const raw = storage.getItem(IMAGE_SEQUENCE_TIMING_STORAGE_KEY);
    if (!raw) return { ...memoryTimingMap };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return { ...memoryTimingMap };
    const out: Record<string, PersistedSequenceTiming> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (!v || typeof v !== "object") continue;
      const obj = v as Record<string, unknown>;
      out[k] = {
        holdFrames: clampImageSequenceHoldFrames(Number(obj.holdFrames ?? 1)),
        reverse: Boolean(obj.reverse),
        loopCount: clampImageSequenceLoopCount(Number(obj.loopCount ?? 1)),
      };
    }
    memoryTimingMap = { ...out };
    return out;
  } catch {
    return { ...memoryTimingMap };
  }
}

function writeTimingEntry(clipId: string, timing: PersistedSequenceTiming | null): void {
  const next = { ...readTimingMap() };
  if (timing) {
    next[clipId] = timing;
  } else {
    delete next[clipId];
  }
  memoryTimingMap = next;
  const storage = getTimingStorage();
  if (!storage) return;
  try {
    storage.setItem(IMAGE_SEQUENCE_TIMING_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ストレージ容量超過時はメモリ状態を維持する
  }
}

export interface ImageSequenceIpcBridge {
  importImageSequenceClip?: (params: {
    trackId: string;
    clipId: string;
    name: string;
    dirPath?: string | null;
    paths?: string[] | null;
    gapPolicy: ImageSequenceGapPolicy;
    substitutePath?: string | null;
    startFrame?: number;
  }) => Promise<void>;
  setClipImageSequenceGapPolicy?: (params: {
    clipId: string;
    gapPolicy: ImageSequenceGapPolicy;
    substitutePath?: string | null;
  }) => Promise<void>;
  replaceClipImageSequenceFrame?: (params: {
    clipId: string;
    frameNumber: number;
    newPath: string;
  }) => Promise<void>;
  exportTimelinePngSequence?: (params: {
    outputDir: string;
    prefix: string;
    startNumber: number;
    padWidth: number;
    transparentBackground: boolean;
  }) => Promise<{ frameCount: number; exportedPaths: string[] } | null>;
}

export interface ImageSequenceStoreState {
  sequences: ImageSequenceSpec[];
  selectedClipId: string | null;
  lastError: string | null;
  lastExportSummary: string | null;
}

const INITIAL_STATE: ImageSequenceStoreState = {
  sequences: [],
  selectedClipId: null,
  lastError: null,
  lastExportSummary: null,
};

let state: ImageSequenceStoreState = INITIAL_STATE;
let ipcBridge: ImageSequenceIpcBridge | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getImageSequenceState(): ImageSequenceStoreState {
  return state;
}

export function useImageSequenceState(): ImageSequenceStoreState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getImageSequenceState,
    getImageSequenceState,
  );
}

export const imageSequenceStoreActions = {
  setIpcBridge(bridge: ImageSequenceIpcBridge | null): void {
    ipcBridge = bridge;
  },

  reset(clearTimingCache = false): void {
    if (clearTimingCache) {
      memoryTimingMap = {};
      getTimingStorage()?.removeItem(IMAGE_SEQUENCE_TIMING_STORAGE_KEY);
    }
    state = INITIAL_STATE;
    emit();
  },

  hydrateFromTimelineClips(
    tracks: ReadonlyArray<{
      id: string;
      clips: ReadonlyArray<{
        id: string;
        name: string;
        imageSequence?: {
          prefix: string;
          padWidth: number;
          startNumber: number;
          endNumber: number;
          totalSlots: number;
          frames: Array<{ number: number; path: string }>;
          missingIndices?: number[];
          gapPolicy: ImageSequenceGapPolicy;
          substitutePath?: string | null;
        } | null;
      }>;
    }>,
  ): void {
    const hydrated: ImageSequenceSpec[] = [];
    for (const track of tracks) {
      for (const clip of track.clips) {
        if (!clip.imageSequence) continue;
        const seq = clip.imageSequence;
        const persisted = readTimingMap()[clip.id];
        hydrated.push({
          id: clip.id,
          clipId: clip.id,
          trackId: track.id,
          name: clip.name,
          prefix: seq.prefix,
          padWidth: seq.padWidth,
          startNumber: seq.startNumber,
          endNumber: seq.endNumber,
          totalSlots: seq.totalSlots,
          frames: seq.frames.map((f) => ({ number: f.number, path: f.path })),
          missingIndices: [...(seq.missingIndices ?? [])],
          gapPolicy: seq.gapPolicy,
          substitutePath: seq.substitutePath ?? null,
          holdFrames: persisted?.holdFrames ?? 1,
          reverse: persisted?.reverse ?? false,
          loopCount: persisted?.loopCount ?? 1,
        });
      }
    }
    if (hydrated.length === 0 && state.sequences.length === 0) return;
    if (hydrated.length > 0) {
      const keepSelected = hydrated.some((s) => s.clipId === state.selectedClipId)
        ? state.selectedClipId
        : hydrated[0].clipId;
      state = {
        ...state,
        sequences: hydrated,
        selectedClipId: keepSelected,
      };
      emit();
    }
  },

  selectSequence(clipId: string | null): void {
    state = { ...state, selectedClipId: clipId, lastError: null };
    emit();
  },

  importFromPaths(
    paths: readonly string[],
    options: {
      trackId?: string;
      clipId?: string;
      name?: string;
      gapPolicy?: ImageSequenceGapPolicy;
      substitutePath?: string | null;
      startFrame?: number;
    } = {},
  ): ImageSequenceSpec | null {
    try {
      const clipId = options.clipId ?? `seq_cel_${state.sequences.length + 1}`;
      const trackId = options.trackId ?? "v2";
      const persisted = readTimingMap()[clipId];
      const spec = buildImageSequenceFromPaths(paths, {
        id: clipId,
        clipId,
        trackId,
        name: options.name,
        gapPolicy: options.gapPolicy ?? "leave_blank",
        substitutePath: options.substitutePath ?? null,
        holdFrames: persisted?.holdFrames ?? 1,
        reverse: persisted?.reverse ?? false,
        loopCount: persisted?.loopCount ?? 1,
      });
      const existingIdx = state.sequences.findIndex((s) => s.clipId === spec.clipId);
      const nextSequences =
        existingIdx >= 0
          ? state.sequences.map((s, idx) => (idx === existingIdx ? spec : s))
          : [...state.sequences, spec];
      state = {
        ...state,
        sequences: nextSequences,
        selectedClipId: spec.clipId,
        lastError: null,
        lastExportSummary: null,
      };
      emit();
      void ipcBridge?.importImageSequenceClip?.({
        trackId: spec.trackId,
        clipId: spec.clipId,
        name: spec.name,
        paths: [...paths],
        gapPolicy: spec.gapPolicy,
        substitutePath: spec.substitutePath,
        startFrame: options.startFrame ?? 0,
      });
      return spec;
    } catch (err) {
      state = {
        ...state,
        lastError: err instanceof Error ? err.message : "連番PNGの読み込みに失敗しました",
      };
      emit();
      return null;
    }
  },

  setGapPolicy(
    clipId: string,
    gapPolicy: ImageSequenceGapPolicy,
    substitutePath?: string | null,
  ): ImageSequenceSpec | null {
    const target = state.sequences.find((s) => s.clipId === clipId);
    if (!target) return null;
    try {
      const updated = updateSequenceGapPolicy(target, gapPolicy, substitutePath);
      state = {
        ...state,
        sequences: state.sequences.map((s) => (s.clipId === clipId ? updated : s)),
        lastError: null,
      };
      emit();
      void ipcBridge?.setClipImageSequenceGapPolicy?.({
        clipId,
        gapPolicy: updated.gapPolicy,
        substitutePath: updated.substitutePath,
      });
      return updated;
    } catch (err) {
      state = {
        ...state,
        lastError: err instanceof Error ? err.message : "欠番処理の更新に失敗しました",
      };
      emit();
      return null;
    }
  },

  setTiming(
    clipId: string,
    patch: {
      holdFrames?: number;
      reverse?: boolean;
      loopCount?: number;
    },
  ): ImageSequenceSpec | null {
    const target = state.sequences.find((s) => s.clipId === clipId);
    if (!target) return null;
    const updated = updateSequenceTiming(target, patch);
    writeTimingEntry(clipId, {
      holdFrames: updated.holdFrames ?? 1,
      reverse: Boolean(updated.reverse),
      loopCount: updated.loopCount ?? 1,
    });
    state = {
      ...state,
      sequences: state.sequences.map((s) => (s.clipId === clipId ? updated : s)),
      lastError: null,
    };
    emit();
    return updated;
  },

  removeSequence(clipId: string): boolean {
    const exists = state.sequences.some((s) => s.clipId === clipId);
    if (!exists) return false;
    writeTimingEntry(clipId, null);
    const nextSequences = state.sequences.filter((s) => s.clipId !== clipId);
    const nextSelected =
      state.selectedClipId === clipId ? (nextSequences[0]?.clipId ?? null) : state.selectedClipId;
    state = {
      ...state,
      sequences: nextSequences,
      selectedClipId: nextSelected,
      lastError: null,
      lastExportSummary: null,
    };
    emit();
    return true;
  },

  replaceFrame(clipId: string, frameNumber: number, newPath: string): ImageSequenceSpec | null {
    const target = state.sequences.find((s) => s.clipId === clipId);
    if (!target) return null;
    try {
      const updated = replaceSequenceFrame(target, frameNumber, newPath);
      state = {
        ...state,
        sequences: state.sequences.map((s) => (s.clipId === clipId ? updated : s)),
        lastError: null,
      };
      emit();
      void ipcBridge?.replaceClipImageSequenceFrame?.({
        clipId,
        frameNumber,
        newPath: newPath.trim(),
      });
      return updated;
    } catch (err) {
      state = {
        ...state,
        lastError: err instanceof Error ? err.message : "フレーム差し替えに失敗しました",
      };
      emit();
      return null;
    }
  },

  async exportTransparentSequence(
    clipId: string,
    options: {
      outputDir: string;
      prefix?: string;
      startNumber?: number;
      padWidth?: number;
      transparentBackground?: boolean;
    },
  ): Promise<{ frameCount: number; exportedPaths: string[] } | null> {
    const target = state.sequences.find((s) => s.clipId === clipId);
    if (!target) {
      state = { ...state, lastError: "書き出し対象の連番PNGが選択されていません" };
      emit();
      return null;
    }
    try {
      const plan = planTransparentPngSequenceExport(target, options);
      if (ipcBridge?.exportTimelinePngSequence) {
        const res = await ipcBridge.exportTimelinePngSequence({
          outputDir: plan.outputDir,
          prefix: plan.prefix,
          startNumber: plan.startNumber,
          padWidth: plan.padWidth,
          transparentBackground: plan.transparentBackground,
        });
        if (res) {
          state = {
            ...state,
            lastError: null,
            lastExportSummary: `${res.frameCount} コマを${plan.transparentBackground ? "透過" : "背景付き"}PNG連番で書き出しました`,
          };
          emit();
          return res;
        }
      }
      state = {
        ...state,
        lastError: null,
        lastExportSummary: `${plan.frameCount} コマを${plan.transparentBackground ? "透過" : "背景付き"}PNG連番（${plan.prefix}${String(plan.startNumber).padStart(plan.padWidth, "0")}.png〜）として準備しました`,
      };
      emit();
      return {
        frameCount: plan.frameCount,
        exportedPaths: plan.plannedPaths,
      };
    } catch (err) {
      state = {
        ...state,
        lastError: err instanceof Error ? err.message : "透過PNG連番の書き出しに失敗しました",
      };
      emit();
      return null;
    }
  },
};
