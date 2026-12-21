import { useSyncExternalStore } from "react";
import {
  clampSafeZoneOpacity,
  DEFAULT_SAFE_ZONE_OPACITY,
  SAFE_ZONE_GUIDE_OPTIONS,
  type SafeZoneGuideModeId,
  setSafeZoneOpacity,
  toggleSafeZoneGuide,
} from "../timeline/safeZoneGuides";

export const PHOTO_SAFE_ZONE_STORAGE_KEY = "shitateya:photo-safe-zones";

export interface PhotoSafeZoneState {
  readonly toolbarOpen: boolean;
  readonly visible: boolean;
  readonly activeGuides: readonly SafeZoneGuideModeId[];
  readonly opacity: number;
  readonly showLabels: boolean;
}

const VALID_GUIDE_IDS = new Set<SafeZoneGuideModeId>(
  SAFE_ZONE_GUIDE_OPTIONS.map((option) => option.id),
);

function sanitizeGuideList(raw: unknown): SafeZoneGuideModeId[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<SafeZoneGuideModeId>();
  const out: SafeZoneGuideModeId[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const candidate = item as SafeZoneGuideModeId;
    if (!VALID_GUIDE_IDS.has(candidate) || seen.has(candidate)) continue;
    seen.add(candidate);
    out.push(candidate);
  }
  return out;
}

export function createDefaultPhotoSafeZoneState(): PhotoSafeZoneState {
  return {
    toolbarOpen: false,
    visible: true,
    activeGuides: [],
    opacity: DEFAULT_SAFE_ZONE_OPACITY,
    showLabels: true,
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

function readPersistedPhotoSafeZoneState(): PhotoSafeZoneState {
  const fallback = createDefaultPhotoSafeZoneState();
  const storage = getStorage();
  if (!storage) return fallback;

  try {
    const raw = storage.getItem(PHOTO_SAFE_ZONE_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return fallback;

    const record = parsed as Record<string, unknown>;
    const activeGuides = sanitizeGuideList(record.activeGuides);
    const opacity =
      typeof record.opacity === "number"
        ? clampSafeZoneOpacity(record.opacity)
        : DEFAULT_SAFE_ZONE_OPACITY;
    const visible = typeof record.visible === "boolean" ? record.visible : true;
    const showLabels = typeof record.showLabels === "boolean" ? record.showLabels : true;

    return {
      // 起動時はキャンバスを圧迫しないよう折りたたみ状態を既定とする
      toolbarOpen: false,
      visible,
      activeGuides,
      opacity,
      showLabels,
    };
  } catch {
    return fallback;
  }
}

function persistPhotoSafeZoneState(state: PhotoSafeZoneState): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      PHOTO_SAFE_ZONE_STORAGE_KEY,
      JSON.stringify({
        visible: state.visible,
        activeGuides: state.activeGuides,
        opacity: state.opacity,
        showLabels: state.showLabels,
      }),
    );
  } catch {
    // ストレージ制限環境ではインメモリ状態のみを維持する
  }
}

/**
 * ツールバー選択状態と外部の `studio.showSafeGuides` フラグから、
 * Photo キャンバス上へ実際に重ねる有効ガイド一覧を導出する。
 */
export function resolveEffectivePhotoSafeGuides(
  state: PhotoSafeZoneState,
  showSafeGuidesFlag: boolean,
): readonly SafeZoneGuideModeId[] {
  if (state.activeGuides.length > 0) {
    return state.activeGuides;
  }
  if (showSafeGuidesFlag) {
    return ["rule_of_thirds", "broadcast_safe"];
  }
  return [];
}

let currentState: PhotoSafeZoneState = readPersistedPhotoSafeZoneState();
const listeners = new Set<() => void>();

function emit(next: PhotoSafeZoneState, persist = true): PhotoSafeZoneState {
  currentState = next;
  if (persist) {
    persistPhotoSafeZoneState(next);
  }
  for (const listener of listeners) {
    listener();
  }
  return next;
}

export function getPhotoSafeZoneState(): PhotoSafeZoneState {
  return currentState;
}

export function subscribePhotoSafeZoneState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePhotoSafeZoneState(): PhotoSafeZoneState {
  return useSyncExternalStore(
    subscribePhotoSafeZoneState,
    getPhotoSafeZoneState,
    getPhotoSafeZoneState,
  );
}

export const photoSafeZoneActions = {
  toggleToolbar(): PhotoSafeZoneState {
    return emit(
      {
        ...currentState,
        toolbarOpen: !currentState.toolbarOpen,
      },
      false,
    );
  },

  setToolbarOpen(open: boolean): PhotoSafeZoneState {
    if (currentState.toolbarOpen === open) return currentState;
    return emit({ ...currentState, toolbarOpen: open }, false);
  },

  toggleVisible(): PhotoSafeZoneState {
    return emit({
      ...currentState,
      visible: !currentState.visible,
    });
  },

  setVisible(visible: boolean): PhotoSafeZoneState {
    if (currentState.visible === visible) return currentState;
    return emit({ ...currentState, visible });
  },

  toggleGuide(
    guideId: SafeZoneGuideModeId,
    seedGuides?: readonly SafeZoneGuideModeId[],
  ): PhotoSafeZoneState {
    const baseGuides =
      currentState.activeGuides.length === 0 && seedGuides && seedGuides.length > 0
        ? seedGuides
        : currentState.activeGuides;
    const toggled = toggleSafeZoneGuide(
      {
        visible: currentState.visible,
        activeGuides: baseGuides,
        opacity: currentState.opacity,
        showLabels: currentState.showLabels,
      },
      guideId,
      { exclusiveSns: true },
    );

    return emit({
      ...currentState,
      visible: toggled.visible,
      activeGuides: toggled.activeGuides,
    });
  },

  setOpacity(opacity: number): PhotoSafeZoneState {
    const updated = setSafeZoneOpacity(
      {
        visible: currentState.visible,
        activeGuides: currentState.activeGuides,
        opacity: currentState.opacity,
        showLabels: currentState.showLabels,
      },
      opacity,
    );
    return emit({
      ...currentState,
      opacity: updated.opacity,
    });
  },

  setShowLabels(showLabels: boolean): PhotoSafeZoneState {
    return emit({ ...currentState, showLabels });
  },

  clearAllGuides(): PhotoSafeZoneState {
    return emit({
      ...currentState,
      activeGuides: [],
    });
  },

  reloadFromStorage(): PhotoSafeZoneState {
    return emit(readPersistedPhotoSafeZoneState(), false);
  },

  resetPhotoSafeZoneState(options?: { readonly clearStorage?: boolean }): PhotoSafeZoneState {
    if (options?.clearStorage) {
      const storage = getStorage();
      try {
        storage?.removeItem(PHOTO_SAFE_ZONE_STORAGE_KEY);
      } catch {
        // ignore storage errors
      }
    }
    return emit(createDefaultPhotoSafeZoneState(), false);
  },
};
