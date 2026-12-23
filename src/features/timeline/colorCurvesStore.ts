import { useSyncExternalStore } from "react";
import {
  buildColorCurvesPresetSpec,
  buildQuickHueAnchorPoints,
  type ColorCurveKind,
  type ColorCurvePoint,
  type ColorCurvesPresetId,
  type ColorCurvesSpec,
  DEFAULT_COLOR_CURVES_SPEC,
  hasActiveColorCurvesEffect,
  isPeriodicHueCurve,
  normalizeColorCurvesSpec,
  normalizeCurvePoints,
  removeColorCurvePoint,
  upsertColorCurvePoint,
} from "./colorCurvesEngine";

export const COLOR_CURVES_STORAGE_KEY = "shitateya.timeline.colorCurves.v1";
export const COLOR_CURVES_KEY_V2_PREFIX = "v2::";
const MAX_COLOR_CURVES_HISTORY = 50;

export interface ColorCurvesHistoryEntry {
  readonly past: readonly ColorCurvesSpec[];
  readonly future: readonly ColorCurvesSpec[];
}

export interface ColorCurvesStoreSnapshot {
  readonly specsByKey: Readonly<Record<string, ColorCurvesSpec>>;
  readonly historyByKey?: Readonly<Record<string, ColorCurvesHistoryEntry>>;
}

function cloneCurvesSpec(spec: ColorCurvesSpec): ColorCurvesSpec {
  return normalizeColorCurvesSpec(spec);
}

const DEFAULT_PROJECT_SCOPE = "default";

/**
 * Frozen module-level default spec so `resolveClipColorCurves` stays
 * referentially stable across renders when no custom color curves are persisted yet.
 */
export const DEFAULT_COLOR_CURVES: ColorCurvesSpec = DEFAULT_COLOR_CURVES_SPEC;

export function buildColorCurvesKey(
  projectId: string | null | undefined,
  clipId: string | null | undefined,
): string | null {
  const cleanClip = typeof clipId === "string" ? clipId.trim() : "";
  if (!cleanClip) return null;
  const cleanProject =
    typeof projectId === "string" && projectId.trim().length > 0
      ? projectId.trim()
      : DEFAULT_PROJECT_SCOPE;
  if (cleanProject !== "v2" && !cleanProject.includes(":") && !cleanClip.includes(":")) {
    return `${cleanProject}::${cleanClip}`;
  }
  return `${COLOR_CURVES_KEY_V2_PREFIX}${JSON.stringify([cleanProject, cleanClip])}`;
}

export function resolveColorCurvesStorage(): Storage | null {
  try {
    if (typeof globalThis.localStorage !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Fallback to sessionStorage
  }
  try {
    if (typeof globalThis.sessionStorage !== "undefined" && globalThis.sessionStorage) {
      return globalThis.sessionStorage;
    }
  } catch {
    // Ignore restricted environments
  }
  return null;
}

function readPersistedColorCurves(): Record<string, ColorCurvesSpec> {
  const storage = resolveColorCurvesStorage();
  if (!storage) return {};
  try {
    const raw = storage.getItem(COLOR_CURVES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const record = parsed as Record<string, unknown>;
    const rawMap =
      record.specsByKey && typeof record.specsByKey === "object"
        ? (record.specsByKey as Record<string, unknown>)
        : record;
    const restored: Record<string, ColorCurvesSpec> = {};
    for (const [key, entry] of Object.entries(rawMap)) {
      if (!key) continue;
      if (key.startsWith(COLOR_CURVES_KEY_V2_PREFIX)) {
        try {
          const decoded = JSON.parse(key.slice(COLOR_CURVES_KEY_V2_PREFIX.length)) as unknown;
          if (
            !Array.isArray(decoded) ||
            decoded.length !== 2 ||
            typeof decoded[0] !== "string" ||
            typeof decoded[1] !== "string"
          ) {
            continue;
          }
          const canonical = buildColorCurvesKey(decoded[0], decoded[1]);
          if (!canonical || canonical !== key) continue;
          restored[canonical] = normalizeColorCurvesSpec(entry);
        } catch {
          // Ignore malformed v2 keys without blocking valid entries
        }
        continue;
      }
      if (!key.includes("::")) continue;
      restored[key] = normalizeColorCurvesSpec(entry);
    }
    return restored;
  } catch {
    return {};
  }
}

function writePersistedColorCurves(snapshot: ColorCurvesStoreSnapshot): void {
  const storage = resolveColorCurvesStorage();
  if (!storage) return;
  try {
    storage.setItem(
      COLOR_CURVES_STORAGE_KEY,
      JSON.stringify({ version: 1, specsByKey: snapshot.specsByKey }),
    );
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

function clearPersistedColorCurves(): void {
  const storage = resolveColorCurvesStorage();
  if (!storage) return;
  try {
    storage.removeItem(COLOR_CURVES_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

let currentSnapshot: ColorCurvesStoreSnapshot = {
  specsByKey: readPersistedColorCurves(),
  historyByKey: {},
};

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function commitSnapshot(next: ColorCurvesStoreSnapshot, persist = true): ColorCurvesStoreSnapshot {
  if (next === currentSnapshot) return currentSnapshot;
  currentSnapshot = next;
  if (persist) {
    writePersistedColorCurves(currentSnapshot);
  }
  emitChange();
  return currentSnapshot;
}

export function getColorCurvesStoreSnapshot(): ColorCurvesStoreSnapshot {
  return currentSnapshot;
}

export function subscribeColorCurvesStore(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useColorCurvesStore(): ColorCurvesStoreSnapshot {
  return useSyncExternalStore(
    subscribeColorCurvesStore,
    getColorCurvesStoreSnapshot,
    getColorCurvesStoreSnapshot,
  );
}

export function resolveClipColorCurves(
  snapshot: ColorCurvesStoreSnapshot,
  projectId: string | null | undefined,
  clipId: string | null | undefined,
): ColorCurvesSpec {
  const key = buildColorCurvesKey(projectId, clipId);
  if (!key) return DEFAULT_COLOR_CURVES;
  return snapshot.specsByKey[key] ?? DEFAULT_COLOR_CURVES;
}

export function resolveActiveColorCurvesForFrame(
  snapshot: ColorCurvesStoreSnapshot,
  projectId: string | null | undefined,
  activeClips: readonly { readonly id: string }[],
  selectedClipId: string | null,
): ColorCurvesSpec | null {
  if (activeClips.length === 0) return null;
  if (selectedClipId && activeClips.some((clip) => clip.id === selectedClipId)) {
    const selectedSpec = resolveClipColorCurves(snapshot, projectId, selectedClipId);
    if (hasActiveColorCurvesEffect(selectedSpec)) return selectedSpec;
  }
  for (let i = activeClips.length - 1; i >= 0; i -= 1) {
    const spec = resolveClipColorCurves(snapshot, projectId, activeClips[i].id);
    if (hasActiveColorCurvesEffect(spec)) return spec;
  }
  return null;
}

function mutateClipColorCurves(
  projectId: string | null | undefined,
  clipId: string | null | undefined,
  updater: (current: ColorCurvesSpec) => ColorCurvesSpec,
): ColorCurvesSpec {
  const key = buildColorCurvesKey(projectId, clipId);
  if (!key) return DEFAULT_COLOR_CURVES;
  const current = currentSnapshot.specsByKey[key] ?? DEFAULT_COLOR_CURVES;
  const next = normalizeColorCurvesSpec(updater(current));
  const prevHistory = currentSnapshot.historyByKey?.[key] ?? { past: [], future: [] };
  commitSnapshot({
    specsByKey: {
      ...currentSnapshot.specsByKey,
      [key]: next,
    },
    historyByKey: {
      ...(currentSnapshot.historyByKey ?? {}),
      [key]: {
        past: [...prevHistory.past, cloneCurvesSpec(current)].slice(-MAX_COLOR_CURVES_HISTORY),
        future: [],
      },
    },
  });
  return next;
}

export function getClipColorCurvesHistoryCounts(
  snapshot: ColorCurvesStoreSnapshot,
  projectId: string | null | undefined,
  clipId: string | null | undefined,
): { undoCount: number; redoCount: number } {
  const key = buildColorCurvesKey(projectId, clipId);
  if (!key) return { undoCount: 0, redoCount: 0 };
  const entry = snapshot.historyByKey?.[key];
  return {
    undoCount: entry?.past.length ?? 0,
    redoCount: entry?.future.length ?? 0,
  };
}

export const colorCurvesActions = {
  getClipColorCurves(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
  ): ColorCurvesSpec {
    return resolveClipColorCurves(currentSnapshot, projectId, clipId);
  },

  setClipColorCurves(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    spec: ColorCurvesSpec,
  ): ColorCurvesSpec {
    return mutateClipColorCurves(projectId, clipId, () => spec);
  },

  setCurvePoints(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    kind: ColorCurveKind,
    points: readonly ColorCurvePoint[],
  ): ColorCurvesSpec {
    return mutateClipColorCurves(projectId, clipId, (current) => ({
      ...current,
      enabled: true,
      presetId: null,
      [kind]: normalizeCurvePoints(kind, points),
    }));
  },

  upsertCurvePoint(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    kind: ColorCurveKind,
    point: ColorCurvePoint,
    replaceIndex?: number,
  ): ColorCurvesSpec {
    return mutateClipColorCurves(projectId, clipId, (current) => ({
      ...current,
      enabled: true,
      presetId: null,
      [kind]: upsertColorCurvePoint(kind, current[kind], point, replaceIndex),
    }));
  },

  removeCurvePoint(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    kind: ColorCurveKind,
    index: number,
  ): ColorCurvesSpec {
    return mutateClipColorCurves(projectId, clipId, (current) => ({
      ...current,
      presetId: null,
      [kind]: removeColorCurvePoint(kind, current[kind], index),
    }));
  },

  addQuickHueAnchor(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    kind: ColorCurveKind,
    hueDeg: number,
    centerY?: number,
  ): ColorCurvesSpec {
    if (!isPeriodicHueCurve(kind)) {
      return resolveClipColorCurves(currentSnapshot, projectId, clipId);
    }
    return mutateClipColorCurves(projectId, clipId, (current) => ({
      ...current,
      enabled: true,
      presetId: null,
      [kind]: buildQuickHueAnchorPoints(current[kind], hueDeg, centerY),
    }));
  },

  applyPreset(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    presetId: ColorCurvesPresetId,
  ): ColorCurvesSpec {
    return mutateClipColorCurves(projectId, clipId, () => buildColorCurvesPresetSpec(presetId));
  },

  toggleEnabled(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
  ): ColorCurvesSpec {
    return mutateClipColorCurves(projectId, clipId, (current) => ({
      ...current,
      enabled: !current.enabled,
    }));
  },

  setEnabled(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    enabled: boolean,
  ): ColorCurvesSpec {
    return mutateClipColorCurves(projectId, clipId, (current) => ({
      ...current,
      enabled,
    }));
  },

  resetCurve(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
    kind: ColorCurveKind,
  ): ColorCurvesSpec {
    return mutateClipColorCurves(projectId, clipId, (current) => ({
      ...current,
      presetId: null,
      [kind]: Object.freeze([]),
    }));
  },

  undo(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
  ): ColorCurvesSpec | null {
    const key = buildColorCurvesKey(projectId, clipId);
    if (!key) return null;
    const entry = currentSnapshot.historyByKey?.[key];
    if (!entry || entry.past.length === 0) return null;
    const current = currentSnapshot.specsByKey[key] ?? DEFAULT_COLOR_CURVES;
    const restored = entry.past[entry.past.length - 1];
    commitSnapshot({
      specsByKey: {
        ...currentSnapshot.specsByKey,
        [key]: restored,
      },
      historyByKey: {
        ...(currentSnapshot.historyByKey ?? {}),
        [key]: {
          past: entry.past.slice(0, -1),
          future: [cloneCurvesSpec(current), ...entry.future].slice(0, MAX_COLOR_CURVES_HISTORY),
        },
      },
    });
    return restored;
  },

  redo(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
  ): ColorCurvesSpec | null {
    const key = buildColorCurvesKey(projectId, clipId);
    if (!key) return null;
    const entry = currentSnapshot.historyByKey?.[key];
    if (!entry || entry.future.length === 0) return null;
    const current = currentSnapshot.specsByKey[key] ?? DEFAULT_COLOR_CURVES;
    const restored = entry.future[0];
    commitSnapshot({
      specsByKey: {
        ...currentSnapshot.specsByKey,
        [key]: restored,
      },
      historyByKey: {
        ...(currentSnapshot.historyByKey ?? {}),
        [key]: {
          past: [...entry.past, cloneCurvesSpec(current)].slice(-MAX_COLOR_CURVES_HISTORY),
          future: entry.future.slice(1),
        },
      },
    });
    return restored;
  },

  resetClipColorCurves(
    projectId: string | null | undefined,
    clipId: string | null | undefined,
  ): ColorCurvesSpec {
    const key = buildColorCurvesKey(projectId, clipId);
    if (!key) return DEFAULT_COLOR_CURVES;
    const current = currentSnapshot.specsByKey[key];
    if (!current) {
      return DEFAULT_COLOR_CURVES;
    }
    const prevHistory = currentSnapshot.historyByKey?.[key] ?? { past: [], future: [] };
    const nextMap = { ...currentSnapshot.specsByKey };
    delete nextMap[key];
    commitSnapshot({
      specsByKey: nextMap,
      historyByKey: {
        ...(currentSnapshot.historyByKey ?? {}),
        [key]: {
          past: [...prevHistory.past, cloneCurvesSpec(current)].slice(-MAX_COLOR_CURVES_HISTORY),
          future: [],
        },
      },
    });
    return DEFAULT_COLOR_CURVES;
  },

  hydrateFromStorage(): ColorCurvesStoreSnapshot {
    const restored = readPersistedColorCurves();
    return commitSnapshot({ specsByKey: restored, historyByKey: {} }, false);
  },

  resetAll(
    projectOrOptions?: string | null | { clearStorage?: boolean },
    clipId?: string | null,
  ): ColorCurvesSpec | undefined {
    if (typeof projectOrOptions === "string" || clipId !== undefined) {
      return colorCurvesActions.resetClipColorCurves(
        typeof projectOrOptions === "string" ? projectOrOptions : null,
        clipId,
      );
    }
    const clearStorage =
      projectOrOptions && typeof projectOrOptions === "object"
        ? projectOrOptions.clearStorage !== false
        : true;
    if (clearStorage) {
      clearPersistedColorCurves();
    }
    commitSnapshot({ specsByKey: {}, historyByKey: {} }, false);
    return undefined;
  },
};
