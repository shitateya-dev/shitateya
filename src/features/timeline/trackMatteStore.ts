import { useSyncExternalStore } from "react";
import type {
  ClipTrackMatteSpecDto,
  TimelineSnapshotDto_Serialize,
  TrackMatteModeDto,
} from "../../generated/bindings";
import {
  type ClipTrackMatteSpec,
  MAX_TRACK_MATTE_FEATHER_PX,
  type TrackMatteMode,
  type TrackMattePreviewViewMode,
  validateClipTrackMatteSpec,
} from "./trackMatteMath";

export interface TrackMatteIpcBridge {
  setClipTrackMatte: (clipId: string, spec: ClipTrackMatteSpec | null) => Promise<void>;
}

export interface TrackMatteStoreState {
  clipMattes: Record<string, ClipTrackMatteSpec>;
  studioModalOpen: boolean;
  selectedFillClipId: string | null;
  previewViewMode: TrackMattePreviewViewMode;
  demoMode: TrackMatteMode;
  demoFeatherPx: number;
  demoHideMatteSource: boolean;
  lastError: string | null;
}

const INITIAL_STATE: TrackMatteStoreState = {
  clipMattes: {},
  studioModalOpen: false,
  selectedFillClipId: null,
  previewViewMode: "composite",
  demoMode: "alpha",
  demoFeatherPx: 0,
  demoHideMatteSource: true,
  lastError: null,
};

let state: TrackMatteStoreState = { ...INITIAL_STATE };
let ipcBridge: TrackMatteIpcBridge | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setState(next: TrackMatteStoreState): void {
  state = next;
  emit();
}

export function clipTrackMatteSpecToDto(spec: ClipTrackMatteSpec): ClipTrackMatteSpecDto {
  return {
    matteClipId: spec.matteClipId,
    mode: spec.mode as TrackMatteModeDto,
    hideMatteSource: spec.hideMatteSource,
    featherPx: Math.max(0, Math.min(MAX_TRACK_MATTE_FEATHER_PX, spec.featherPx)),
    enabled: spec.enabled,
  };
}

export function clipTrackMatteDtoToSpec(dto: ClipTrackMatteSpecDto): ClipTrackMatteSpec {
  return {
    matteClipId: dto.matteClipId,
    mode: dto.mode as TrackMatteMode,
    hideMatteSource: dto.hideMatteSource,
    featherPx:
      typeof dto.featherPx === "number" && Number.isFinite(dto.featherPx)
        ? Math.max(0, Math.min(MAX_TRACK_MATTE_FEATHER_PX, dto.featherPx))
        : 0,
    enabled: dto.enabled,
  };
}

export function getTrackMatteState(): TrackMatteStoreState {
  return state;
}

export function subscribeTrackMatte(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTrackMatteState(): TrackMatteStoreState {
  return useSyncExternalStore(subscribeTrackMatte, getTrackMatteState, getTrackMatteState);
}

function areSpecsEqual(a: ClipTrackMatteSpec, b: ClipTrackMatteSpec): boolean {
  return (
    a.matteClipId === b.matteClipId &&
    a.mode === b.mode &&
    a.hideMatteSource === b.hideMatteSource &&
    Math.abs(a.featherPx - b.featherPx) < 1e-6 &&
    a.enabled === b.enabled
  );
}

export const trackMatteStoreActions = {
  setIpcBridge(bridge: TrackMatteIpcBridge | null): void {
    ipcBridge = bridge;
  },

  hydrateFromTimeline(rawMattes: Partial<Record<string, ClipTrackMatteSpecDto>> | undefined): void {
    const nextMattes: Record<string, ClipTrackMatteSpec> = {};
    if (rawMattes) {
      for (const [clipId, dto] of Object.entries(rawMattes)) {
        if (dto) {
          nextMattes[clipId] = clipTrackMatteDtoToSpec(dto);
        }
      }
    }
    setState({
      ...state,
      clipMattes: nextMattes,
      lastError: null,
    });
  },

  openStudioModal(fillClipId?: string | null): void {
    const nextFill = fillClipId ?? state.selectedFillClipId;
    if (
      state.studioModalOpen &&
      nextFill === state.selectedFillClipId &&
      state.lastError === null
    ) {
      return;
    }
    setState({
      ...state,
      studioModalOpen: true,
      selectedFillClipId: nextFill,
      lastError: null,
    });
  },

  closeStudioModal(): void {
    if (!state.studioModalOpen && state.lastError === null) return;
    setState({
      ...state,
      studioModalOpen: false,
      lastError: null,
    });
  },

  selectFillClip(clipId: string | null): void {
    if (state.selectedFillClipId === clipId && state.lastError === null) return;
    setState({
      ...state,
      selectedFillClipId: clipId,
      lastError: null,
    });
  },

  setPreviewViewMode(viewMode: TrackMattePreviewViewMode): void {
    if (state.previewViewMode === viewMode) return;
    setState({
      ...state,
      previewViewMode: viewMode,
    });
  },

  updateDemoSettings(patch: {
    mode?: TrackMatteMode;
    featherPx?: number;
    hideMatteSource?: boolean;
  }): void {
    const nextMode = patch.mode ?? state.demoMode;
    const nextFeather =
      patch.featherPx !== undefined
        ? Math.max(0, Math.min(MAX_TRACK_MATTE_FEATHER_PX, patch.featherPx))
        : state.demoFeatherPx;
    const nextHide = patch.hideMatteSource ?? state.demoHideMatteSource;
    if (
      nextMode === state.demoMode &&
      Math.abs(nextFeather - state.demoFeatherPx) < 1e-6 &&
      nextHide === state.demoHideMatteSource &&
      state.lastError === null
    ) {
      return;
    }
    setState({
      ...state,
      demoMode: nextMode,
      demoFeatherPx: nextFeather,
      demoHideMatteSource: nextHide,
      lastError: null,
    });
  },

  setClipTrackMatte(
    clipId: string,
    spec: ClipTrackMatteSpec | null,
    timeline?: TimelineSnapshotDto_Serialize | null,
  ): boolean {
    if (!spec) {
      if (!Object.hasOwn(state.clipMattes, clipId)) {
        if (state.lastError !== null) {
          setState({ ...state, lastError: null });
        }
        return true;
      }
      const nextMattes = { ...state.clipMattes };
      delete nextMattes[clipId];
      setState({
        ...state,
        clipMattes: nextMattes,
        lastError: null,
      });
      void ipcBridge?.setClipTrackMatte(clipId, null);
      return true;
    }

    const validation = validateClipTrackMatteSpec(timeline, clipId, spec, state.clipMattes);
    if (!validation.ok) {
      setState({
        ...state,
        lastError: validation.error,
      });
      return false;
    }

    const normalized: ClipTrackMatteSpec = {
      matteClipId: spec.matteClipId.trim(),
      mode: spec.mode,
      hideMatteSource: spec.hideMatteSource,
      featherPx: Math.max(0, Math.min(MAX_TRACK_MATTE_FEATHER_PX, spec.featherPx)),
      enabled: spec.enabled,
    };
    const existing = state.clipMattes[clipId];
    if (existing && areSpecsEqual(existing, normalized) && state.lastError === null) {
      return true;
    }
    setState({
      ...state,
      clipMattes: {
        ...state.clipMattes,
        [clipId]: normalized,
      },
      lastError: null,
    });
    void ipcBridge?.setClipTrackMatte(clipId, normalized);
    return true;
  },

  clearError(): void {
    if (state.lastError !== null) {
      setState({ ...state, lastError: null });
    }
  },

  reset(): void {
    setState({ ...INITIAL_STATE });
  },
};
