import { useSyncExternalStore } from "react";
import {
  type AspectMaskId,
  clampAspectMaskOpacity,
  clampSafeZoneOpacity,
  DEFAULT_ASPECT_MASK_OPACITY,
  DEFAULT_SAFE_ZONE_OPACITY,
  isAspectMaskId,
  isSnsSafeZonePresetId,
  normalizeFrameDimensions,
  recommendSnsPresetForAspect,
  SAFE_ZONE_GUIDE_OPTIONS,
  type SafeZoneGuideModeId,
  type SnsSafeZonePresetId,
  toggleSafeZoneGuide,
} from "./safeZoneGuides";

export type VerticalSnsSafeZonePresetId =
  "tiktok_9_16" | "reels_9_16" | "shorts_9_16" | "instagram_4_5";

export interface MonitorSafeZoneState {
  readonly toolbarOpen: boolean;
  readonly visible: boolean;
  readonly activeGuides: readonly SafeZoneGuideModeId[];
  readonly opacity: number;
  readonly showLabels: boolean;
  readonly lastVerticalSnsPreset: VerticalSnsSafeZonePresetId;
  readonly aspectMask: AspectMaskId;
  readonly aspectMaskOpacity: number;
}

export const MONITOR_SAFE_ZONE_STORAGE_KEY = "shitateya:monitor-safe-zones:v1";

const VALID_GUIDE_IDS = new Set<SafeZoneGuideModeId>(SAFE_ZONE_GUIDE_OPTIONS.map((opt) => opt.id));

function isVerticalSnsPresetId(id: SafeZoneGuideModeId): id is VerticalSnsSafeZonePresetId {
  return (
    id === "tiktok_9_16" || id === "reels_9_16" || id === "shorts_9_16" || id === "instagram_4_5"
  );
}

function sanitizeGuideList(raw: unknown): SafeZoneGuideModeId[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<SafeZoneGuideModeId>();
  const result: SafeZoneGuideModeId[] = [];
  for (const item of raw) {
    if (typeof item === "string" && VALID_GUIDE_IDS.has(item as SafeZoneGuideModeId)) {
      const id = item as SafeZoneGuideModeId;
      if (!seen.has(id)) {
        seen.add(id);
        result.push(id);
      }
    }
  }
  return result;
}

function createDefaultMonitorSafeZoneState(): MonitorSafeZoneState {
  return {
    toolbarOpen: false,
    visible: true,
    activeGuides: [],
    opacity: DEFAULT_SAFE_ZONE_OPACITY,
    showLabels: true,
    lastVerticalSnsPreset: "tiktok_9_16",
    aspectMask: "none",
    aspectMaskOpacity: DEFAULT_ASPECT_MASK_OPACITY,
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

function readPersistedMonitorSafeZoneState(): MonitorSafeZoneState {
  const fallback = createDefaultMonitorSafeZoneState();
  const storage = getStorage();
  if (!storage) return fallback;

  try {
    const raw = storage.getItem(MONITOR_SAFE_ZONE_STORAGE_KEY);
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
    const lastVerticalSnsPreset =
      typeof record.lastVerticalSnsPreset === "string" &&
      isVerticalSnsPresetId(record.lastVerticalSnsPreset as SafeZoneGuideModeId)
        ? (record.lastVerticalSnsPreset as VerticalSnsSafeZonePresetId)
        : "tiktok_9_16";
    const aspectMask: AspectMaskId = isAspectMaskId(record.aspectMask) ? record.aspectMask : "none";
    const aspectMaskOpacity =
      typeof record.aspectMaskOpacity === "number"
        ? clampAspectMaskOpacity(record.aspectMaskOpacity)
        : DEFAULT_ASPECT_MASK_OPACITY;

    return {
      // 起動時はコンパクトな折りたたみ状態を維持する
      toolbarOpen: false,
      visible,
      activeGuides,
      opacity,
      showLabels,
      lastVerticalSnsPreset,
      aspectMask,
      aspectMaskOpacity,
    };
  } catch {
    return fallback;
  }
}

function persistMonitorSafeZoneState(state: MonitorSafeZoneState): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      MONITOR_SAFE_ZONE_STORAGE_KEY,
      JSON.stringify({
        visible: state.visible,
        activeGuides: state.activeGuides,
        opacity: state.opacity,
        showLabels: state.showLabels,
        lastVerticalSnsPreset: state.lastVerticalSnsPreset,
        aspectMask: state.aspectMask,
        aspectMaskOpacity: state.aspectMaskOpacity,
      }),
    );
  } catch {
    // ストレージ容量超過や制限環境ではインメモリ状態のみを維持する
  }
}

/**
 * 外部の `studio.showSafeGuides` フラグとユーザー選択ガイド一覧から、
 * 実際にモニターへ描画する有効ガイド一覧を導出する。
 */
export function resolveEffectiveMonitorSafeGuides(
  state: MonitorSafeZoneState,
  showSafeGuidesFlag: boolean,
  frameWidth: number,
  frameHeight: number,
): readonly SafeZoneGuideModeId[] {
  if (state.activeGuides.length > 0) {
    return state.activeGuides;
  }
  if (showSafeGuidesFlag) {
    return ["broadcast_safe", recommendSnsPresetForAspect(frameWidth, frameHeight)];
  }
  return [];
}

/**
 * 縦横比プリセット切替時に、SNS UI 安全域プリセットを 9:16（TikTok/Reels/Shorts）と
 * 16:9（YouTube）の間で自動追従させる純粋変換。
 * 構図ガイド（三分割・黄金比・中央）や放送安全域はそのまま保持する。
 */
export function adaptSafeZoneStateForAspect(
  state: MonitorSafeZoneState,
  width: number,
  height: number,
  options?: { readonly autoActivateIfEmpty?: boolean },
): MonitorSafeZoneState {
  const dims = normalizeFrameDimensions(width, height);
  const isVertical = dims.height > dims.width;
  const isHorizontal = dims.width > dims.height;

  if (state.activeGuides.length === 0) {
    if (!options?.autoActivateIfEmpty) {
      return state;
    }
    const preset: SnsSafeZonePresetId = isVertical ? state.lastVerticalSnsPreset : "youtube_16_9";
    return {
      ...state,
      visible: true,
      activeGuides: ["broadcast_safe", preset],
    };
  }

  let nextLastVertical = state.lastVerticalSnsPreset;
  let changed = false;
  const nextGuides: SafeZoneGuideModeId[] = [];

  for (const guideId of state.activeGuides) {
    if (!isSnsSafeZonePresetId(guideId)) {
      nextGuides.push(guideId);
      continue;
    }

    if (isVertical && guideId === "youtube_16_9") {
      nextGuides.push(nextLastVertical);
      changed = true;
    } else if (isHorizontal && isVerticalSnsPresetId(guideId)) {
      nextLastVertical = guideId;
      nextGuides.push("youtube_16_9");
      changed = true;
    } else {
      if (isVerticalSnsPresetId(guideId)) {
        nextLastVertical = guideId;
      }
      nextGuides.push(guideId);
    }
  }

  if (!changed && nextLastVertical === state.lastVerticalSnsPreset) {
    return state;
  }

  return {
    ...state,
    activeGuides: Array.from(new Set(nextGuides)),
    lastVerticalSnsPreset: nextLastVertical,
  };
}

let currentState: MonitorSafeZoneState = readPersistedMonitorSafeZoneState();
const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitState(next: MonitorSafeZoneState, shouldPersist: boolean): MonitorSafeZoneState {
  currentState = next;
  if (shouldPersist) {
    persistMonitorSafeZoneState(next);
  }
  emitChange();
  return next;
}

export function getMonitorSafeZoneState(): MonitorSafeZoneState {
  return currentState;
}

export function subscribeMonitorSafeZoneState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMonitorSafeZoneState(): MonitorSafeZoneState {
  return useSyncExternalStore(
    subscribeMonitorSafeZoneState,
    getMonitorSafeZoneState,
    getMonitorSafeZoneState,
  );
}

export const monitorSafeZoneActions = {
  setToolbarOpen(open: boolean): MonitorSafeZoneState {
    if (currentState.toolbarOpen === open) return currentState;
    return commitState({ ...currentState, toolbarOpen: open }, false);
  },

  toggleToolbar(): MonitorSafeZoneState {
    return commitState({ ...currentState, toolbarOpen: !currentState.toolbarOpen }, false);
  },

  setVisible(visible: boolean): MonitorSafeZoneState {
    if (currentState.visible === visible) return currentState;
    return commitState({ ...currentState, visible }, true);
  },

  toggleVisible(): MonitorSafeZoneState {
    return commitState({ ...currentState, visible: !currentState.visible }, true);
  },

  toggleGuide(
    guideId: SafeZoneGuideModeId,
    baseActiveGuides?: readonly SafeZoneGuideModeId[],
  ): MonitorSafeZoneState {
    const seedGuides =
      baseActiveGuides && currentState.activeGuides.length === 0
        ? baseActiveGuides
        : currentState.activeGuides;
    const toggled = toggleSafeZoneGuide(
      {
        visible: currentState.visible,
        activeGuides: seedGuides,
        opacity: currentState.opacity,
        showLabels: currentState.showLabels,
      },
      guideId,
    );

    const lastVerticalSnsPreset =
      toggled.activeGuides.includes(guideId) && isVerticalSnsPresetId(guideId)
        ? guideId
        : currentState.lastVerticalSnsPreset;

    return commitState(
      {
        ...currentState,
        visible: toggled.activeGuides.length > 0 ? true : currentState.visible,
        activeGuides: toggled.activeGuides,
        lastVerticalSnsPreset,
      },
      true,
    );
  },

  setActiveGuides(guides: readonly SafeZoneGuideModeId[]): MonitorSafeZoneState {
    const sanitized = sanitizeGuideList(guides);
    let lastVerticalSnsPreset = currentState.lastVerticalSnsPreset;
    for (const id of sanitized) {
      if (isVerticalSnsPresetId(id)) {
        lastVerticalSnsPreset = id;
      }
    }
    return commitState(
      {
        ...currentState,
        visible: sanitized.length > 0 ? true : currentState.visible,
        activeGuides: sanitized,
        lastVerticalSnsPreset,
      },
      true,
    );
  },

  setOpacity(opacity: number): MonitorSafeZoneState {
    const clamped = clampSafeZoneOpacity(opacity);
    if (currentState.opacity === clamped) return currentState;
    return commitState({ ...currentState, opacity: clamped }, true);
  },

  setAspectMask(aspectMask: AspectMaskId): MonitorSafeZoneState {
    const safeMask = isAspectMaskId(aspectMask) ? aspectMask : "none";
    if (currentState.aspectMask === safeMask) return currentState;
    return commitState({ ...currentState, aspectMask: safeMask }, true);
  },

  setAspectMaskOpacity(opacity: number): MonitorSafeZoneState {
    const clamped = clampAspectMaskOpacity(opacity);
    if (currentState.aspectMaskOpacity === clamped) return currentState;
    return commitState({ ...currentState, aspectMaskOpacity: clamped }, true);
  },

  setShowLabels(showLabels: boolean): MonitorSafeZoneState {
    if (currentState.showLabels === showLabels) return currentState;
    return commitState({ ...currentState, showLabels }, true);
  },

  clearAllGuides(): MonitorSafeZoneState {
    return commitState(
      {
        ...currentState,
        activeGuides: [],
      },
      true,
    );
  },

  syncPresetForAspect(
    width: number,
    height: number,
    options?: { readonly autoActivateIfEmpty?: boolean },
  ): MonitorSafeZoneState {
    const adapted = adaptSafeZoneStateForAspect(currentState, width, height, options);
    if (adapted === currentState) return currentState;
    return commitState(adapted, true);
  },

  hydrateFromStorage(): MonitorSafeZoneState {
    return commitState(readPersistedMonitorSafeZoneState(), false);
  },

  reset(options?: { readonly clearStorage?: boolean }): MonitorSafeZoneState {
    const clearStorage = options?.clearStorage ?? true;
    if (clearStorage) {
      const storage = getStorage();
      try {
        storage?.removeItem(MONITOR_SAFE_ZONE_STORAGE_KEY);
      } catch {
        // ignore storage errors
      }
    }
    return commitState(createDefaultMonitorSafeZoneState(), false);
  },
};
