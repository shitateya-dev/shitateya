import { useSyncExternalStore } from "react";
import {
  applyAutoWbToConfig,
  type ColorMatchWipeConfig,
  getBuiltinReferenceShots,
  type ReferenceShotProfile,
  registerReferenceShotInConfig,
  updateWipeSettingsInConfig,
  type WhiteBalanceMode,
  type WipeCompareMode,
} from "./ColorMatchWipePanel";
import { resolveLutStorage } from "./clipLutStore";
import {
  type ColorStatsLab,
  createNeutralWhiteBalanceSolution,
  type WhiteBalanceSolution,
  type WipeOrientation,
} from "./colorMatchEngine";

/**
 * Full persisted Color Match & Split-Screen Wipe state for Photo projects and Timeline clips.
 * Extends `ColorMatchWipeConfig` with per-stage enable switches and a non-destructive master bypass.
 */
export interface ColorMatchWipeState extends ColorMatchWipeConfig {
  /** Enables/disables Auto White Balance while keeping solved gains intact */
  readonly whiteBalanceEnabled: boolean;
  /** Enables/disables Reference Shot CIE Lab Color Match while keeping the reference shot intact */
  readonly matchEnabled: boolean;
  /** Non-destructive master bypass: suspends WB, Shot Match, and Split-Screen Wipe without losing settings */
  readonly bypassed: boolean;
}

export interface PersistedReferenceShotEntry {
  readonly id: string;
  readonly label: string;
  readonly source: "capture" | "upload" | "preset";
  readonly stats: ColorStatsLab;
}

export interface PersistedColorMatchWipePayloadEntry {
  readonly whiteBalance: WhiteBalanceSolution;
  readonly whiteBalanceStrength: number;
  readonly whiteBalanceEnabled: boolean;
  readonly whitePointRgb: readonly [number, number, number];
  readonly whiteBalanceMode: WhiteBalanceMode;
  readonly referenceShot: PersistedReferenceShotEntry | null;
  readonly matchStrength: number;
  readonly matchEnabled: boolean;
  readonly wipeEnabled: boolean;
  readonly wipePositionPct: number;
  readonly wipeOrientation: WipeOrientation;
  readonly wipeCompareMode: WipeCompareMode;
  readonly bypassed: boolean;
}

export interface ClipColorMatchStoreState {
  readonly colorMatchByClip: Record<string, ColorMatchWipeState>;
}

const CLIP_COLOR_MATCH_STORAGE_KEY = "shitateya.timeline.clipColorMatch.v1";

const VALID_WB_MODES = new Set<WhiteBalanceMode>(["none", "gray-world", "white-point"]);
const VALID_WIPE_ORIENTATIONS = new Set<WipeOrientation>(["vertical", "horizontal"]);
const VALID_WIPE_COMPARE_MODES = new Set<WipeCompareMode>(["before-after", "reference-current"]);
const VALID_REF_SOURCES = new Set<ReferenceShotProfile["source"]>(["capture", "upload", "preset"]);

function clampNumber(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export function clampColorMatchStrength(value: number): number {
  const clamped = clampNumber(value, 0, 1, 1);
  return Math.round(clamped * 100) / 100;
}

export function clampWipePositionPct(value: number): number {
  return Math.round(clampNumber(value, 0, 100, 50));
}

function clampByte(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(255, Math.round(value)));
}

function normalizeWhiteBalanceSolution(raw: unknown): WhiteBalanceSolution {
  const defaults = createNeutralWhiteBalanceSolution();
  if (!raw || typeof raw !== "object") return defaults;
  const obj = raw as Record<string, unknown>;
  return {
    rGain: Math.round(clampNumber(obj.rGain as number, 0.2, 6.0, defaults.rGain) * 10000) / 10000,
    gGain: Math.round(clampNumber(obj.gGain as number, 0.2, 6.0, defaults.gGain) * 10000) / 10000,
    bGain: Math.round(clampNumber(obj.bGain as number, 0.2, 6.0, defaults.bGain) * 10000) / 10000,
    temperatureDelta:
      Math.round(clampNumber(obj.temperatureDelta as number, -100, 100, 0) * 10) / 10,
    tintDelta: Math.round(clampNumber(obj.tintDelta as number, -100, 100, 0) * 10) / 10,
  };
}

function normalizeColorStatsLab(raw: unknown): ColorStatsLab | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const meanL = obj.meanL;
  const stdL = obj.stdL;
  const meanA = obj.meanA;
  const stdA = obj.stdA;
  const meanB = obj.meanB;
  const stdB = obj.stdB;
  if (
    typeof meanL !== "number" ||
    !Number.isFinite(meanL) ||
    typeof stdL !== "number" ||
    !Number.isFinite(stdL) ||
    typeof meanA !== "number" ||
    !Number.isFinite(meanA) ||
    typeof stdA !== "number" ||
    !Number.isFinite(stdA) ||
    typeof meanB !== "number" ||
    !Number.isFinite(meanB) ||
    typeof stdB !== "number" ||
    !Number.isFinite(stdB)
  ) {
    return null;
  }
  return {
    meanL: clampNumber(meanL, 0, 100, 50),
    stdL: clampNumber(stdL, 0, 100, 0),
    meanA: clampNumber(meanA, -128, 127, 0),
    stdA: clampNumber(stdA, 0, 128, 0),
    meanB: clampNumber(meanB, -128, 127, 0),
    stdB: clampNumber(stdB, 0, 128, 0),
  };
}

function normalizeReferenceShotProfile(raw: unknown): ReferenceShotProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" && obj.id.trim().length > 0 ? obj.id.trim() : null;
  const label =
    typeof obj.label === "string" && obj.label.trim().length > 0 ? obj.label.trim() : null;
  const source: ReferenceShotProfile["source"] =
    typeof obj.source === "string" &&
    VALID_REF_SOURCES.has(obj.source as ReferenceShotProfile["source"])
      ? (obj.source as ReferenceShotProfile["source"])
      : "capture";
  const stats = normalizeColorStatsLab(obj.stats);
  if (!id || !label || !stats) return null;

  let previewRgba: ReferenceShotProfile["previewRgba"];
  if (obj.previewRgba && typeof obj.previewRgba === "object") {
    const rawBuf = obj.previewRgba as Record<string, unknown>;
    if (
      typeof rawBuf.width === "number" &&
      rawBuf.width > 0 &&
      typeof rawBuf.height === "number" &&
      rawBuf.height > 0 &&
      rawBuf.data instanceof Uint8ClampedArray
    ) {
      previewRgba = {
        width: Math.floor(rawBuf.width),
        height: Math.floor(rawBuf.height),
        data: rawBuf.data,
      };
    }
  }

  // Re-attach built-in preset preview buffer transparently after localStorage hydration
  if (!previewRgba && source === "preset") {
    const presetMatch = getBuiltinReferenceShots().find((item) => item.id === id);
    if (presetMatch?.previewRgba) {
      previewRgba = presetMatch.previewRgba;
    }
  }

  return {
    id,
    label,
    source,
    stats,
    ...(previewRgba ? { previewRgba } : {}),
  };
}

export function createDefaultColorMatchWipeState(): ColorMatchWipeState {
  return {
    whiteBalance: createNeutralWhiteBalanceSolution(),
    whiteBalanceStrength: 1,
    whiteBalanceEnabled: false,
    whitePointRgb: [255, 255, 255],
    whiteBalanceMode: "none",
    referenceShot: null,
    matchStrength: 1,
    matchEnabled: false,
    wipeEnabled: false,
    wipePositionPct: 50,
    wipeOrientation: "vertical",
    wipeCompareMode: "before-after",
    bypassed: false,
  };
}

export function cloneColorMatchWipeState(state: ColorMatchWipeState): ColorMatchWipeState {
  return {
    whiteBalance: { ...state.whiteBalance },
    whiteBalanceStrength: state.whiteBalanceStrength,
    whiteBalanceEnabled: state.whiteBalanceEnabled,
    whitePointRgb: [state.whitePointRgb[0], state.whitePointRgb[1], state.whitePointRgb[2]],
    whiteBalanceMode: state.whiteBalanceMode,
    referenceShot: state.referenceShot
      ? {
          id: state.referenceShot.id,
          label: state.referenceShot.label,
          source: state.referenceShot.source,
          stats: { ...state.referenceShot.stats },
          ...(state.referenceShot.previewRgba
            ? { previewRgba: state.referenceShot.previewRgba }
            : {}),
        }
      : null,
    matchStrength: state.matchStrength,
    matchEnabled: state.matchEnabled,
    wipeEnabled: state.wipeEnabled,
    wipePositionPct: state.wipePositionPct,
    wipeOrientation: state.wipeOrientation,
    wipeCompareMode: state.wipeCompareMode,
    bypassed: state.bypassed,
  };
}

export function normalizeColorMatchWipeState(raw: unknown): ColorMatchWipeState {
  const defaults = createDefaultColorMatchWipeState();
  if (!raw || typeof raw !== "object") {
    return defaults;
  }
  const obj = raw as Record<string, unknown>;
  const whiteBalance = normalizeWhiteBalanceSolution(obj.whiteBalance);
  const whiteBalanceStrength =
    typeof obj.whiteBalanceStrength === "number"
      ? clampColorMatchStrength(obj.whiteBalanceStrength)
      : defaults.whiteBalanceStrength;
  const whiteBalanceMode: WhiteBalanceMode =
    typeof obj.whiteBalanceMode === "string" &&
    VALID_WB_MODES.has(obj.whiteBalanceMode as WhiteBalanceMode)
      ? (obj.whiteBalanceMode as WhiteBalanceMode)
      : defaults.whiteBalanceMode;

  const rawWp = Array.isArray(obj.whitePointRgb) ? obj.whitePointRgb : defaults.whitePointRgb;
  const whitePointRgb: readonly [number, number, number] = [
    clampByte(rawWp[0], 255),
    clampByte(rawWp[1], 255),
    clampByte(rawWp[2], 255),
  ];

  const referenceShot = normalizeReferenceShotProfile(obj.referenceShot);
  const matchStrength =
    typeof obj.matchStrength === "number"
      ? clampColorMatchStrength(obj.matchStrength)
      : defaults.matchStrength;

  const whiteBalanceEnabled =
    typeof obj.whiteBalanceEnabled === "boolean"
      ? obj.whiteBalanceEnabled && whiteBalanceMode !== "none"
      : whiteBalanceMode !== "none";
  const matchEnabled =
    typeof obj.matchEnabled === "boolean"
      ? obj.matchEnabled && referenceShot !== null
      : referenceShot !== null;

  const wipeEnabled = typeof obj.wipeEnabled === "boolean" ? obj.wipeEnabled : defaults.wipeEnabled;
  const wipePositionPct =
    typeof obj.wipePositionPct === "number"
      ? clampWipePositionPct(obj.wipePositionPct)
      : defaults.wipePositionPct;
  const wipeOrientation: WipeOrientation =
    typeof obj.wipeOrientation === "string" &&
    VALID_WIPE_ORIENTATIONS.has(obj.wipeOrientation as WipeOrientation)
      ? (obj.wipeOrientation as WipeOrientation)
      : defaults.wipeOrientation;
  const rawCompareMode: WipeCompareMode =
    typeof obj.wipeCompareMode === "string" &&
    VALID_WIPE_COMPARE_MODES.has(obj.wipeCompareMode as WipeCompareMode)
      ? (obj.wipeCompareMode as WipeCompareMode)
      : defaults.wipeCompareMode;
  const wipeCompareMode: WipeCompareMode =
    rawCompareMode === "reference-current" && !referenceShot ? "before-after" : rawCompareMode;

  const bypassed = typeof obj.bypassed === "boolean" ? obj.bypassed : false;

  return {
    whiteBalance,
    whiteBalanceStrength,
    whiteBalanceEnabled,
    whitePointRgb,
    whiteBalanceMode,
    referenceShot,
    matchStrength,
    matchEnabled,
    wipeEnabled,
    wipePositionPct,
    wipeOrientation,
    wipeCompareMode,
    bypassed,
  };
}

/**
 * Strips heavy RGBA preview buffers before serializing to `localStorage` so only
 * compact gains, CIE Lab statistics, labels, and wipe settings are persisted.
 */
export function serializeColorMatchWipeStateForStorage(
  state: ColorMatchWipeState,
): PersistedColorMatchWipePayloadEntry {
  return {
    whiteBalance: { ...state.whiteBalance },
    whiteBalanceStrength: state.whiteBalanceStrength,
    whiteBalanceEnabled: state.whiteBalanceEnabled,
    whitePointRgb: [state.whitePointRgb[0], state.whitePointRgb[1], state.whitePointRgb[2]],
    whiteBalanceMode: state.whiteBalanceMode,
    referenceShot: state.referenceShot
      ? {
          id: state.referenceShot.id,
          label: state.referenceShot.label,
          source: state.referenceShot.source,
          stats: { ...state.referenceShot.stats },
        }
      : null,
    matchStrength: state.matchStrength,
    matchEnabled: state.matchEnabled,
    wipeEnabled: state.wipeEnabled,
    wipePositionPct: state.wipePositionPct,
    wipeOrientation: state.wipeOrientation,
    wipeCompareMode: state.wipeCompareMode,
    bypassed: state.bypassed,
  };
}

/**
 * Merges a `ColorMatchWipeConfig` emitted by `ColorMatchWipePanel` into a full
 * `ColorMatchWipeState`, automatically activating WB / Shot Match when freshly
 * solved or registered and preserving per-stage enable flags otherwise.
 */
export function mergeColorMatchPanelConfig(
  prev: ColorMatchWipeState,
  nextConfig: ColorMatchWipeConfig | ColorMatchWipeState,
): ColorMatchWipeState {
  const wbChanged =
    nextConfig.whiteBalanceMode !== prev.whiteBalanceMode ||
    nextConfig.whiteBalance.rGain !== prev.whiteBalance.rGain ||
    nextConfig.whiteBalance.gGain !== prev.whiteBalance.gGain ||
    nextConfig.whiteBalance.bGain !== prev.whiteBalance.bGain;
  const refChanged = (nextConfig.referenceShot?.id ?? null) !== (prev.referenceShot?.id ?? null);

  const explicitWbEnabled =
    "whiteBalanceEnabled" in nextConfig && typeof nextConfig.whiteBalanceEnabled === "boolean"
      ? nextConfig.whiteBalanceEnabled
      : undefined;
  const explicitMatchEnabled =
    "matchEnabled" in nextConfig && typeof nextConfig.matchEnabled === "boolean"
      ? nextConfig.matchEnabled
      : undefined;
  const explicitBypassed =
    "bypassed" in nextConfig && typeof nextConfig.bypassed === "boolean"
      ? nextConfig.bypassed
      : undefined;

  const whiteBalanceEnabled =
    nextConfig.whiteBalanceMode === "none"
      ? false
      : wbChanged
        ? true
        : (explicitWbEnabled ?? prev.whiteBalanceEnabled);

  const matchEnabled =
    nextConfig.referenceShot === null
      ? false
      : refChanged
        ? true
        : (explicitMatchEnabled ?? prev.matchEnabled);

  const bypassed = wbChanged || refChanged ? false : (explicitBypassed ?? prev.bypassed);

  return normalizeColorMatchWipeState({
    ...nextConfig,
    whiteBalanceEnabled,
    matchEnabled,
    bypassed,
  });
}

export function hasActiveAutoWhiteBalance(state: ColorMatchWipeState | null | undefined): boolean {
  return Boolean(
    state &&
      !state.bypassed &&
      state.whiteBalanceEnabled &&
      state.whiteBalanceMode !== "none" &&
      state.whiteBalanceStrength > 0,
  );
}

export function hasActiveShotColorMatch(state: ColorMatchWipeState | null | undefined): boolean {
  return Boolean(
    state &&
      !state.bypassed &&
      state.matchEnabled &&
      state.referenceShot !== null &&
      state.matchStrength > 0,
  );
}

export function hasActiveColorMatchWipe(state: ColorMatchWipeState | null | undefined): boolean {
  return Boolean(
    state &&
      !state.bypassed &&
      (hasActiveAutoWhiteBalance(state) || hasActiveShotColorMatch(state) || state.wipeEnabled),
  );
}

export function isColorMatchWipeNonDefault(state: ColorMatchWipeState | null | undefined): boolean {
  if (!state) return false;
  return (
    state.whiteBalanceMode !== "none" ||
    state.referenceShot !== null ||
    state.wipeEnabled ||
    state.wipePositionPct !== 50 ||
    state.wipeOrientation !== "vertical" ||
    state.bypassed
  );
}

export function formatColorMatchBadgeLabel(state: ColorMatchWipeState): string | null {
  if (state.bypassed) return "バイパス";
  const parts: string[] = [];
  if (hasActiveAutoWhiteBalance(state)) {
    parts.push(`WB ${Math.round(clampColorMatchStrength(state.whiteBalanceStrength) * 100)}%`);
  }
  if (hasActiveShotColorMatch(state)) {
    parts.push(`一致 ${Math.round(clampColorMatchStrength(state.matchStrength) * 100)}%`);
  }
  if (state.wipeEnabled) {
    parts.push(`ワイプ ${clampWipePositionPct(state.wipePositionPct)}%`);
  }
  return parts.length > 0 ? parts.join(" / ") : null;
}

interface PersistedClipColorMatchPayload {
  colorMatchByClip?: Record<string, unknown>;
}

function readPersistedClipColorMatchState(): ClipColorMatchStoreState {
  const storage = resolveLutStorage();
  if (!storage) {
    return { colorMatchByClip: {} };
  }
  try {
    const raw = storage.getItem(CLIP_COLOR_MATCH_STORAGE_KEY);
    if (!raw) {
      return { colorMatchByClip: {} };
    }
    const parsed = JSON.parse(raw) as PersistedClipColorMatchPayload;
    const colorMatchByClip: Record<string, ColorMatchWipeState> = {};
    if (
      parsed &&
      typeof parsed === "object" &&
      parsed.colorMatchByClip &&
      typeof parsed.colorMatchByClip === "object"
    ) {
      for (const [clipId, entry] of Object.entries(parsed.colorMatchByClip)) {
        if (clipId) {
          colorMatchByClip[clipId] = normalizeColorMatchWipeState(entry);
        }
      }
    }
    return { colorMatchByClip };
  } catch {
    return { colorMatchByClip: {} };
  }
}

function writePersistedClipColorMatchState(next: ClipColorMatchStoreState): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    const serializedByClip: Record<string, PersistedColorMatchWipePayloadEntry> = {};
    for (const [clipId, entry] of Object.entries(next.colorMatchByClip)) {
      serializedByClip[clipId] = serializeColorMatchWipeStateForStorage(entry);
    }
    storage.setItem(
      CLIP_COLOR_MATCH_STORAGE_KEY,
      JSON.stringify({ colorMatchByClip: serializedByClip }),
    );
  } catch {
    // Ignore storage quota or private-mode write errors
  }
}

function clearPersistedClipColorMatchState(): void {
  const storage = resolveLutStorage();
  if (!storage) return;
  try {
    storage.removeItem(CLIP_COLOR_MATCH_STORAGE_KEY);
  } catch {
    // Ignore storage removal errors
  }
}

let clipColorMatchState: ClipColorMatchStoreState = readPersistedClipColorMatchState();
const clipColorMatchListeners = new Set<() => void>();

function emitClipColorMatchState(): void {
  for (const listener of clipColorMatchListeners) {
    listener();
  }
}

function updateClipColorMatchState(
  updater: (prev: ClipColorMatchStoreState) => ClipColorMatchStoreState,
  persist = true,
): void {
  clipColorMatchState = updater(clipColorMatchState);
  if (persist) {
    writePersistedClipColorMatchState(clipColorMatchState);
  }
  emitClipColorMatchState();
}

export function getClipColorMatchStoreState(): ClipColorMatchStoreState {
  return clipColorMatchState;
}

export function subscribeClipColorMatchStore(listener: () => void): () => void {
  clipColorMatchListeners.add(listener);
  return () => {
    clipColorMatchListeners.delete(listener);
  };
}

export function useClipColorMatchStore(): ClipColorMatchStoreState {
  return useSyncExternalStore(
    subscribeClipColorMatchStore,
    getClipColorMatchStoreState,
    getClipColorMatchStoreState,
  );
}

export function resolveClipColorMatchWipe(
  storeState: ClipColorMatchStoreState,
  clipId: string | null | undefined,
): ColorMatchWipeState {
  if (clipId && storeState.colorMatchByClip[clipId]) {
    return storeState.colorMatchByClip[clipId];
  }
  return createDefaultColorMatchWipeState();
}

export const clipColorMatchActions = {
  setClipColorMatchWipe(
    clipId: string,
    next: ColorMatchWipeState | ColorMatchWipeConfig,
  ): ColorMatchWipeState {
    const current = resolveClipColorMatchWipe(clipColorMatchState, clipId);
    const merged = mergeColorMatchPanelConfig(current, next);
    updateClipColorMatchState((prev) => ({
      ...prev,
      colorMatchByClip: {
        ...prev.colorMatchByClip,
        [clipId]: merged,
      },
    }));
    return cloneColorMatchWipeState(merged);
  },

  runClipAutoWhiteBalance(
    clipId: string,
    rgba: Uint8ClampedArray,
    mode: Exclude<WhiteBalanceMode, "none">,
    whitePointRgb?: readonly [number, number, number],
  ): ColorMatchWipeState {
    const current = resolveClipColorMatchWipe(clipColorMatchState, clipId);
    const { nextConfig } = applyAutoWbToConfig(current, rgba, mode, whitePointRgb);
    return clipColorMatchActions.setClipColorMatchWipe(clipId, {
      ...nextConfig,
      whiteBalanceEnabled: true,
      matchEnabled: current.matchEnabled,
      bypassed: false,
    });
  },

  setClipWhiteBalanceEnabled(clipId: string, enabled: boolean): ColorMatchWipeState {
    const current = resolveClipColorMatchWipe(clipColorMatchState, clipId);
    return clipColorMatchActions.setClipColorMatchWipe(clipId, {
      ...current,
      whiteBalanceEnabled: Boolean(enabled) && current.whiteBalanceMode !== "none",
    });
  },

  setClipWhiteBalanceStrength(clipId: string, strength: number): ColorMatchWipeState {
    const current = resolveClipColorMatchWipe(clipColorMatchState, clipId);
    return clipColorMatchActions.setClipColorMatchWipe(clipId, {
      ...current,
      whiteBalanceStrength: clampColorMatchStrength(strength),
    });
  },

  setClipReferenceShot(
    clipId: string,
    reference: ReferenceShotProfile | null,
  ): ColorMatchWipeState {
    const current = resolveClipColorMatchWipe(clipColorMatchState, clipId);
    const nextConfig = registerReferenceShotInConfig(current, reference);
    return clipColorMatchActions.setClipColorMatchWipe(clipId, {
      ...nextConfig,
      whiteBalanceEnabled: current.whiteBalanceEnabled,
      matchEnabled: reference !== null,
      bypassed: reference !== null ? false : current.bypassed,
    });
  },

  setClipMatchEnabled(clipId: string, enabled: boolean): ColorMatchWipeState {
    const current = resolveClipColorMatchWipe(clipColorMatchState, clipId);
    return clipColorMatchActions.setClipColorMatchWipe(clipId, {
      ...current,
      matchEnabled: Boolean(enabled) && current.referenceShot !== null,
    });
  },

  setClipMatchStrength(clipId: string, strength: number): ColorMatchWipeState {
    const current = resolveClipColorMatchWipe(clipColorMatchState, clipId);
    return clipColorMatchActions.setClipColorMatchWipe(clipId, {
      ...current,
      matchStrength: clampColorMatchStrength(strength),
    });
  },

  updateClipWipeSettings(
    clipId: string,
    patch: Partial<
      Pick<
        ColorMatchWipeConfig,
        "wipeEnabled" | "wipePositionPct" | "wipeOrientation" | "wipeCompareMode"
      >
    >,
  ): ColorMatchWipeState {
    const current = resolveClipColorMatchWipe(clipColorMatchState, clipId);
    const nextConfig = updateWipeSettingsInConfig(current, patch);
    return clipColorMatchActions.setClipColorMatchWipe(clipId, {
      ...nextConfig,
      whiteBalanceEnabled: current.whiteBalanceEnabled,
      matchEnabled: current.matchEnabled,
      bypassed: current.bypassed,
    });
  },

  setClipColorMatchBypass(clipId: string, bypassed: boolean): ColorMatchWipeState {
    const current = resolveClipColorMatchWipe(clipColorMatchState, clipId);
    return clipColorMatchActions.setClipColorMatchWipe(clipId, {
      ...current,
      bypassed: Boolean(bypassed),
    });
  },

  resetClipColorMatchWipe(clipId: string): ColorMatchWipeState {
    const defaults = createDefaultColorMatchWipeState();
    updateClipColorMatchState((prev) => ({
      ...prev,
      colorMatchByClip: {
        ...prev.colorMatchByClip,
        [clipId]: defaults,
      },
    }));
    return cloneColorMatchWipeState(defaults);
  },

  hydrateFromStorage(): ClipColorMatchStoreState {
    clipColorMatchState = readPersistedClipColorMatchState();
    emitClipColorMatchState();
    return clipColorMatchState;
  },

  resetClipColorMatchState(options?: { clearStorage?: boolean }): void {
    if (options?.clearStorage !== false) {
      clearPersistedClipColorMatchState();
    }
    clipColorMatchState = {
      colorMatchByClip: {},
    };
    emitClipColorMatchState();
  },
};
