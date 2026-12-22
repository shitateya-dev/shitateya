import { useSyncExternalStore } from "react";
import {
  clampSourcePlayheadMs,
  clearInOut,
  createInitialSourceMonitorState,
  DEFAULT_SOURCE_IMAGE_DURATION_MS,
  mapMediaKindToSourceAssetKind,
  markInAtPlayhead,
  markOutAtPlayhead,
  resolveSourceAssetDurationMs,
  resolveSourceSelectionRange,
  type SourceAssetKind,
  type SourceMonitorDisplayMode,
  type SourceMonitorState,
  updateSourceMonitorDuration,
} from "./sourceMonitorEngine";

export interface SourceMonitorStoreSnapshot {
  readonly displayMode: SourceMonitorDisplayMode;
  readonly source: SourceMonitorState;
  readonly sourceFocused: boolean;
}

export interface LoadSourceAssetInput {
  readonly assetId: string;
  readonly assetName: string;
  readonly kind: SourceAssetKind | "composite" | "photo" | "model3d" | "transition";
  readonly sourcePath: string;
  readonly durationMs?: number | null;
  readonly defaultImageDurationMs?: number;
  readonly preserveInOutIfSameAsset?: boolean;
  readonly switchDisplayMode?: SourceMonitorDisplayMode | "auto";
  readonly preferDualView?: boolean;
}

function createInitialStoreSnapshot(): SourceMonitorStoreSnapshot {
  return {
    displayMode: "program",
    source: createInitialSourceMonitorState(),
    sourceFocused: false,
  };
}

let currentSnapshot: SourceMonitorStoreSnapshot = createInitialStoreSnapshot();
const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitSnapshot(next: SourceMonitorStoreSnapshot): SourceMonitorStoreSnapshot {
  if (next === currentSnapshot) return currentSnapshot;
  currentSnapshot = next;
  emitChange();
  return currentSnapshot;
}

function commitSourceState(
  nextSource: SourceMonitorState,
  extra?: Partial<Pick<SourceMonitorStoreSnapshot, "displayMode" | "sourceFocused">>,
): SourceMonitorStoreSnapshot {
  if (
    nextSource === currentSnapshot.source &&
    (extra?.displayMode === undefined || extra.displayMode === currentSnapshot.displayMode) &&
    (extra?.sourceFocused === undefined || extra.sourceFocused === currentSnapshot.sourceFocused)
  ) {
    return currentSnapshot;
  }
  return commitSnapshot({
    displayMode: extra?.displayMode ?? currentSnapshot.displayMode,
    source: nextSource,
    sourceFocused: extra?.sourceFocused ?? currentSnapshot.sourceFocused,
  });
}

export function getSourceMonitorStoreSnapshot(): SourceMonitorStoreSnapshot {
  return currentSnapshot;
}

export function subscribeSourceMonitorStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSourceMonitorStore(): SourceMonitorStoreSnapshot {
  return useSyncExternalStore(
    subscribeSourceMonitorStore,
    getSourceMonitorStoreSnapshot,
    getSourceMonitorStoreSnapshot,
  );
}

export const sourceMonitorStoreActions = {
  setDisplayMode(displayMode: SourceMonitorDisplayMode): SourceMonitorStoreSnapshot {
    if (currentSnapshot.displayMode === displayMode) return currentSnapshot;
    const stopPlaybackWhenHidden = displayMode === "program" && currentSnapshot.source.isPlaying;
    const nextSource = stopPlaybackWhenHidden
      ? { ...currentSnapshot.source, isPlaying: false, rangePlaybackActive: false }
      : currentSnapshot.source;
    return commitSnapshot({
      displayMode,
      source: nextSource,
      sourceFocused:
        displayMode === "source"
          ? true
          : displayMode === "program"
            ? false
            : currentSnapshot.sourceFocused,
    });
  },

  setSourceFocused(focused: boolean): SourceMonitorStoreSnapshot {
    if (currentSnapshot.sourceFocused === focused) return currentSnapshot;
    return commitSnapshot({
      ...currentSnapshot,
      sourceFocused: focused,
    });
  },

  loadAsset(input: LoadSourceAssetInput): SourceMonitorStoreSnapshot {
    const assetKind = mapMediaKindToSourceAssetKind(input.kind);
    const durationMs = resolveSourceAssetDurationMs(
      assetKind,
      input.durationMs,
      input.defaultImageDurationMs ?? DEFAULT_SOURCE_IMAGE_DURATION_MS,
    );
    const sameAsset =
      input.preserveInOutIfSameAsset &&
      currentSnapshot.source.assetId === input.assetId &&
      currentSnapshot.source.sourcePath === input.sourcePath;

    const nextSource: SourceMonitorState = sameAsset
      ? {
          ...currentSnapshot.source,
          assetName: input.assetName,
          assetKind,
          durationMs,
          playheadMs: clampSourcePlayheadMs(currentSnapshot.source.playheadMs, durationMs),
          isPlaying: false,
          rangePlaybackActive: false,
        }
      : {
          assetId: input.assetId,
          assetName: input.assetName,
          assetKind,
          sourcePath: input.sourcePath,
          durationMs,
          playheadMs: 0,
          inMs: null,
          outMs: null,
          isPlaying: false,
          loopRange: currentSnapshot.source.loopRange,
          rangePlaybackActive: false,
        };

    let nextDisplayMode = currentSnapshot.displayMode;
    if (input.switchDisplayMode === "auto") {
      if (currentSnapshot.displayMode === "program") {
        nextDisplayMode = input.preferDualView ? "dual" : "source";
      }
    } else if (input.switchDisplayMode) {
      nextDisplayMode = input.switchDisplayMode;
    }

    return commitSourceState(nextSource, {
      displayMode: nextDisplayMode,
      sourceFocused: nextDisplayMode !== "program",
    });
  },

  clearLoadedAsset(): SourceMonitorStoreSnapshot {
    return commitSourceState(createInitialSourceMonitorState());
  },

  setPlayheadMs(ms: number): SourceMonitorStoreSnapshot {
    const nextMs = clampSourcePlayheadMs(ms, currentSnapshot.source.durationMs);
    if (nextMs === currentSnapshot.source.playheadMs) return currentSnapshot;
    return commitSourceState({
      ...currentSnapshot.source,
      playheadMs: nextMs,
    });
  },

  setPlaying(
    isPlaying: boolean,
    options?: { readonly rangeOnly?: boolean },
  ): SourceMonitorStoreSnapshot {
    const src = currentSnapshot.source;
    if (!src.assetId || src.durationMs <= 0) {
      if (!src.isPlaying && !src.rangePlaybackActive) return currentSnapshot;
      return commitSourceState({ ...src, isPlaying: false, rangePlaybackActive: false });
    }
    const rangeOnly = options?.rangeOnly ?? false;
    let nextPlayheadMs = src.playheadMs;
    if (isPlaying) {
      if (rangeOnly) {
        const range = resolveSourceSelectionRange(src);
        if (nextPlayheadMs < range.startMs || nextPlayheadMs >= range.endMs) {
          nextPlayheadMs = range.startMs;
        }
      } else if (nextPlayheadMs >= src.durationMs) {
        nextPlayheadMs = 0;
      }
    }
    return commitSourceState({
      ...src,
      playheadMs: nextPlayheadMs,
      isPlaying,
      rangePlaybackActive: isPlaying ? rangeOnly : false,
    });
  },

  togglePlaying(): SourceMonitorStoreSnapshot {
    return sourceMonitorStoreActions.setPlaying(!currentSnapshot.source.isPlaying, {
      rangeOnly: false,
    });
  },

  playSelectionRange(): SourceMonitorStoreSnapshot {
    const src = currentSnapshot.source;
    if (!src.assetId || src.durationMs <= 0) return currentSnapshot;
    const range = resolveSourceSelectionRange(src);
    return commitSourceState({
      ...src,
      playheadMs: range.startMs,
      isPlaying: true,
      rangePlaybackActive: true,
    });
  },

  toggleLoopRange(): SourceMonitorStoreSnapshot {
    return commitSourceState({
      ...currentSnapshot.source,
      loopRange: !currentSnapshot.source.loopRange,
    });
  },

  setLoopRange(loopRange: boolean): SourceMonitorStoreSnapshot {
    if (currentSnapshot.source.loopRange === loopRange) return currentSnapshot;
    return commitSourceState({
      ...currentSnapshot.source,
      loopRange,
    });
  },

  markIn(explicitMs?: number): SourceMonitorStoreSnapshot {
    return commitSourceState(markInAtPlayhead(currentSnapshot.source, explicitMs));
  },

  markOut(explicitMs?: number): SourceMonitorStoreSnapshot {
    return commitSourceState(markOutAtPlayhead(currentSnapshot.source, explicitMs));
  },

  clearInOut(): SourceMonitorStoreSnapshot {
    return commitSourceState(clearInOut(currentSnapshot.source));
  },

  setSourceDurationMs(durationMs: number): SourceMonitorStoreSnapshot {
    return commitSourceState(updateSourceMonitorDuration(currentSnapshot.source, durationMs));
  },

  reset(): SourceMonitorStoreSnapshot {
    return commitSnapshot(createInitialStoreSnapshot());
  },
};
