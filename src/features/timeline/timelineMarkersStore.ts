import { useSyncExternalStore } from "react";
import {
  addMarker as addMarkerPure,
  type BeatGridConfig,
  clampTimeMs,
  createDefaultBeatGridConfig,
  DEFAULT_MARKER_COLOR,
  isMarkerColor,
  type MarkerBatchImportResult,
  type MarkerBatchShiftResult,
  type MarkerBatchSnapResult,
  moveMarker as moveMarkerPure,
  normalizeBeatGridConfig,
  parseMarkersFromText,
  removeMarker as removeMarkerPure,
  removeMarkersByIds,
  type SnapTargetKind,
  shiftMarkersTime,
  snapMarkersToBeatGrid,
  snapTimeToMarkersAndBeats,
  sortMarkers,
  type TimelineMarker,
  type TimelineMarkerDraft,
  type TimelineMarkerPatch,
  updateMarker as updateMarkerPure,
} from "./timelineMarkersBeat";

export const TIMELINE_MARKERS_STORAGE_KEY_PREFIX = "shitateya:timeline-markers-beat:v1";
export const DEFAULT_MARKERS_PROJECT_ID = "default";
export const MAX_TIMELINE_MARKER_HISTORY = 50;

export interface TimelineMarkerHistoryStatus {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoCount: number;
  readonly redoCount: number;
}

interface MarkerHistoryEntry {
  readonly past: readonly (readonly TimelineMarker[])[];
  readonly future: readonly (readonly TimelineMarker[])[];
}

const EMPTY_MARKER_HISTORY_STATUS: TimelineMarkerHistoryStatus = Object.freeze({
  canUndo: false,
  canRedo: false,
  undoCount: 0,
  redoCount: 0,
});

function cloneMarkerList(markers: readonly TimelineMarker[]): TimelineMarker[] {
  return markers.map((marker) => (marker.durationMs !== undefined ? { ...marker } : { ...marker }));
}

function areMarkerListsEqual(a: readonly TimelineMarker[], b: readonly TimelineMarker[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const ma = a[i];
    const mb = b[i];
    if (
      ma.id !== mb.id ||
      ma.timeMs !== mb.timeMs ||
      ma.durationMs !== mb.durationMs ||
      ma.name !== mb.name ||
      ma.note !== mb.note ||
      ma.color !== mb.color ||
      ma.isChapter !== mb.isChapter
    ) {
      return false;
    }
  }
  return true;
}

export interface TimelineMarkersBeatSnapshot {
  readonly markers: readonly TimelineMarker[];
  readonly beatConfig: BeatGridConfig;
}

export interface TimelineMarkersBeatState extends TimelineMarkersBeatSnapshot {
  readonly projectId: string;
  readonly panelOpen: boolean;
}

export type TimelineSnapKind = SnapTargetKind | "clip";

export interface TimelineSnapOutcome {
  readonly snappedMs: number;
  readonly guideMs: number | null;
  readonly kind: TimelineSnapKind;
  readonly label?: string;
}

export function getTimelineMarkersStorageKey(
  projectId: string = DEFAULT_MARKERS_PROJECT_ID,
): string {
  const normalizedId = projectId.trim() || DEFAULT_MARKERS_PROJECT_ID;
  return `${TIMELINE_MARKERS_STORAGE_KEY_PREFIX}:${normalizedId}`;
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

function sanitizeMarkerList(raw: unknown): TimelineMarker[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const sanitized: TimelineMarker[] = [];

  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === "string" ? record.id.trim() : "";
    if (!id || seenIds.has(id)) continue;
    if (typeof record.timeMs !== "number" || !Number.isFinite(record.timeMs)) continue;

    seenIds.add(id);
    const timeMs = clampTimeMs(record.timeMs);
    const durationMs =
      typeof record.durationMs === "number" &&
      Number.isFinite(record.durationMs) &&
      record.durationMs > 0
        ? Math.round(record.durationMs)
        : undefined;
    const color =
      typeof record.color === "string" && isMarkerColor(record.color)
        ? record.color
        : DEFAULT_MARKER_COLOR;
    const name = typeof record.name === "string" ? record.name : "";
    const note = typeof record.note === "string" ? record.note : "";
    const isChapter = Boolean(record.isChapter);

    sanitized.push(
      durationMs !== undefined
        ? { id, timeMs, durationMs, name, note, color, isChapter }
        : { id, timeMs, name, note, color, isChapter },
    );
  }

  return sortMarkers(sanitized);
}

function sanitizeBeatConfig(raw: unknown): BeatGridConfig {
  if (!raw || typeof raw !== "object") {
    return createDefaultBeatGridConfig();
  }
  const record = raw as Record<string, unknown>;
  const defaults = createDefaultBeatGridConfig();
  return normalizeBeatGridConfig({
    enabled: typeof record.enabled === "boolean" ? record.enabled : defaults.enabled,
    bpm: typeof record.bpm === "number" ? record.bpm : defaults.bpm,
    offsetMs: typeof record.offsetMs === "number" ? record.offsetMs : defaults.offsetMs,
    timeSignatureNumerator:
      typeof record.timeSignatureNumerator === "number"
        ? (record.timeSignatureNumerator as BeatGridConfig["timeSignatureNumerator"])
        : defaults.timeSignatureNumerator,
    snapToBeat: typeof record.snapToBeat === "boolean" ? record.snapToBeat : defaults.snapToBeat,
    snapThresholdMs:
      typeof record.snapThresholdMs === "number"
        ? record.snapThresholdMs
        : defaults.snapThresholdMs,
  });
}

function createDefaultSnapshot(): TimelineMarkersBeatSnapshot {
  return {
    markers: [],
    beatConfig: createDefaultBeatGridConfig(),
  };
}

function readPersistedSnapshotOrNull(projectId: string): TimelineMarkersBeatSnapshot | null {
  const storage = getStorage();
  if (!storage) return null;

  try {
    const raw = storage.getItem(getTimelineMarkersStorageKey(projectId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;

    const record = parsed as Record<string, unknown>;
    return {
      markers: sanitizeMarkerList(record.markers),
      beatConfig: sanitizeBeatConfig(record.beatConfig),
    };
  } catch {
    return null;
  }
}

export function readPersistedTimelineMarkers(
  projectId: string = DEFAULT_MARKERS_PROJECT_ID,
): TimelineMarkersBeatSnapshot {
  return readPersistedSnapshotOrNull(projectId) ?? createDefaultSnapshot();
}

function persistSnapshot(projectId: string, snapshot: TimelineMarkersBeatSnapshot): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(
      getTimelineMarkersStorageKey(projectId),
      JSON.stringify({
        markers: snapshot.markers,
        beatConfig: snapshot.beatConfig,
      }),
    );
  } catch {
    // ストレージ容量超過や制限環境ではインメモリ状態のみを維持する
  }
}

function createDefaultState(
  projectId: string = DEFAULT_MARKERS_PROJECT_ID,
): TimelineMarkersBeatState {
  const persisted = readPersistedTimelineMarkers(projectId);
  return {
    projectId: projectId.trim() || DEFAULT_MARKERS_PROJECT_ID,
    markers: persisted.markers,
    beatConfig: persisted.beatConfig,
    panelOpen: false,
  };
}

/**
 * レンダー時（SSR を含む）に対象プロジェクトのマーカー・ビート設定を安全に解決する。
 * アクティブプロジェクトと一致すればそのまま返し、未切替時は永続化済みデータを優先して参照する。
 */
export function resolveTimelineMarkersForProject(
  state: TimelineMarkersBeatState,
  projectId?: string | null,
): TimelineMarkersBeatSnapshot {
  const normalizedId = projectId?.trim() || DEFAULT_MARKERS_PROJECT_ID;
  if (state.projectId === normalizedId) {
    return { markers: state.markers, beatConfig: state.beatConfig };
  }
  const persisted = readPersistedSnapshotOrNull(normalizedId);
  if (persisted) {
    return persisted;
  }
  if (state.projectId === DEFAULT_MARKERS_PROJECT_ID) {
    return { markers: state.markers, beatConfig: state.beatConfig };
  }
  return createDefaultSnapshot();
}

const SNAP_TIE_EPSILON_MS = 0.5;

function snapKindPriority(kind: TimelineSnapKind): number {
  switch (kind) {
    case "marker":
      return 4;
    case "downbeat":
      return 3;
    case "beat":
      return 2;
    case "clip":
      return 1;
    case "none":
      return 0;
  }
}

function findNearestBasePoint(
  targetMs: number,
  baseSnapPoints: readonly number[],
  thresholdMs: number,
): { readonly pointMs: number; readonly distanceMs: number } | null {
  let bestPoint: number | null = null;
  let bestDist = thresholdMs + 1;

  for (const pt of baseSnapPoints) {
    if (!Number.isFinite(pt)) continue;
    const dist = Math.abs(targetMs - pt);
    if (dist <= thresholdMs && dist < bestDist) {
      bestDist = dist;
      bestPoint = pt;
    }
  }

  return bestPoint !== null ? { pointMs: bestPoint, distanceMs: bestDist } : null;
}

/**
 * タイムラインルーラーのスクラブ位置を、クリップ端・色分けマーカー・BPM ビートグリッドへ吸着させる。
 */
export function resolveTimelineScrubSnap(params: {
  readonly rawMs: number;
  readonly totalDurationMs: number;
  readonly snapEnabled: boolean;
  readonly baseSnapPoints: readonly number[];
  readonly baseThresholdMs: number;
  readonly markers: readonly TimelineMarker[];
  readonly beatConfig: BeatGridConfig;
}): TimelineSnapOutcome {
  const {
    rawMs,
    totalDurationMs,
    snapEnabled,
    baseSnapPoints,
    baseThresholdMs,
    markers,
    beatConfig,
  } = params;
  const clamped = clampTimeMs(rawMs, totalDurationMs > 0 ? totalDurationMs : undefined);
  if (!snapEnabled) {
    return { snappedMs: clamped, guideMs: null, kind: "none" };
  }

  let best: TimelineSnapOutcome & { readonly distanceMs: number } = {
    snappedMs: clamped,
    guideMs: null,
    kind: "none",
    distanceMs: Number.POSITIVE_INFINITY,
  };

  const markerBeatSnap = snapTimeToMarkersAndBeats(clamped, markers, beatConfig, totalDurationMs);
  if (markerBeatSnap.kind !== "none") {
    best = {
      snappedMs: markerBeatSnap.snappedMs,
      guideMs: markerBeatSnap.snappedMs,
      kind: markerBeatSnap.kind,
      label: markerBeatSnap.label,
      distanceMs: markerBeatSnap.distanceMs,
    };
  }

  const nearestBase = findNearestBasePoint(clamped, baseSnapPoints, baseThresholdMs);
  if (nearestBase) {
    const isCloser =
      best.kind === "none" ||
      nearestBase.distanceMs < best.distanceMs - SNAP_TIE_EPSILON_MS ||
      (Math.abs(nearestBase.distanceMs - best.distanceMs) <= SNAP_TIE_EPSILON_MS &&
        snapKindPriority("clip") > snapKindPriority(best.kind));
    if (isCloser) {
      best = {
        snappedMs: nearestBase.pointMs,
        guideMs: nearestBase.pointMs,
        kind: "clip",
        distanceMs: nearestBase.distanceMs,
      };
    }
  }

  return {
    snappedMs: best.snappedMs,
    guideMs: best.guideMs,
    kind: best.kind,
    label: best.label,
  };
}

/**
 * クリップ移動ドラッグ時の開始・終了エッジを、クリップ端・色分けマーカー・BPM ビートグリッドへ吸着させる。
 */
export function resolveTimelineClipDragSnap(params: {
  readonly rawStartMs: number;
  readonly clipDurationMs: number;
  readonly totalDurationMs: number;
  readonly snapEnabled: boolean;
  readonly baseSnapPoints: readonly number[];
  readonly baseThresholdMs: number;
  readonly markers: readonly TimelineMarker[];
  readonly beatConfig: BeatGridConfig;
}): TimelineSnapOutcome {
  const {
    rawStartMs,
    clipDurationMs,
    totalDurationMs,
    snapEnabled,
    baseSnapPoints,
    baseThresholdMs,
    markers,
    beatConfig,
  } = params;
  const clampedStart = Math.max(0, Math.round(Number.isFinite(rawStartMs) ? rawStartMs : 0));
  if (!snapEnabled) {
    return { snappedMs: clampedStart, guideMs: null, kind: "none" };
  }

  const safeDuration = Math.max(0, Math.round(clipDurationMs));
  const rawEnd = clampedStart + safeDuration;
  const effectiveTotal = Math.max(totalDurationMs, rawEnd + 1000);

  type Candidate = TimelineSnapOutcome & { readonly distanceMs: number };
  let best: Candidate = {
    snappedMs: clampedStart,
    guideMs: null,
    kind: "none",
    distanceMs: Number.POSITIVE_INFINITY,
  };

  const consider = (candidate: Candidate) => {
    if (candidate.kind === "none") return;
    if (best.kind === "none") {
      best = candidate;
      return;
    }
    if (Math.abs(candidate.distanceMs - best.distanceMs) <= SNAP_TIE_EPSILON_MS) {
      if (snapKindPriority(candidate.kind) > snapKindPriority(best.kind)) {
        best = candidate;
      }
      return;
    }
    if (candidate.distanceMs < best.distanceMs) {
      best = candidate;
    }
  };

  // 1) Base snap points (clip edges, playhead, adjustment clips, proEdits markers)
  for (const pt of baseSnapPoints) {
    if (!Number.isFinite(pt)) continue;
    const startDist = Math.abs(clampedStart - pt);
    if (startDist <= baseThresholdMs) {
      consider({
        snappedMs: Math.max(0, Math.round(pt)),
        guideMs: Math.round(pt),
        kind: "clip",
        distanceMs: startDist,
      });
    }
    if (safeDuration > 0 && pt >= safeDuration) {
      const endDist = Math.abs(rawEnd - pt);
      if (endDist <= baseThresholdMs) {
        consider({
          snappedMs: Math.max(0, Math.round(pt - safeDuration)),
          guideMs: Math.round(pt),
          kind: "clip",
          distanceMs: endDist,
        });
      }
    }
  }

  // 2) Color-coded timeline markers & BPM beat grid (start edge + end edge)
  const startSnap = snapTimeToMarkersAndBeats(clampedStart, markers, beatConfig, effectiveTotal);
  if (startSnap.kind !== "none") {
    consider({
      snappedMs: Math.max(0, Math.round(startSnap.snappedMs)),
      guideMs: Math.round(startSnap.snappedMs),
      kind: startSnap.kind,
      label: startSnap.label,
      distanceMs: startSnap.distanceMs,
    });
  }

  if (safeDuration > 0) {
    const endSnap = snapTimeToMarkersAndBeats(rawEnd, markers, beatConfig, effectiveTotal);
    if (endSnap.kind !== "none" && endSnap.snappedMs >= safeDuration) {
      consider({
        snappedMs: Math.max(0, Math.round(endSnap.snappedMs - safeDuration)),
        guideMs: Math.round(endSnap.snappedMs),
        kind: endSnap.kind,
        label: endSnap.label,
        distanceMs: endSnap.distanceMs,
      });
    }
  }

  return {
    snappedMs: best.snappedMs,
    guideMs: best.guideMs,
    kind: best.kind,
    label: best.label,
  };
}

let currentState: TimelineMarkersBeatState = createDefaultState();
const historyByProject = new Map<string, MarkerHistoryEntry>();
const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function recordMarkerHistory(
  projectId: string,
  prevMarkers: readonly TimelineMarker[],
  nextMarkers: readonly TimelineMarker[],
): void {
  if (areMarkerListsEqual(prevMarkers, nextMarkers)) return;
  const entry = historyByProject.get(projectId) ?? { past: [], future: [] };
  const nextPast = [...entry.past, cloneMarkerList(prevMarkers)];
  if (nextPast.length > MAX_TIMELINE_MARKER_HISTORY) {
    nextPast.splice(0, nextPast.length - MAX_TIMELINE_MARKER_HISTORY);
  }
  historyByProject.set(projectId, {
    past: nextPast,
    future: [],
  });
}

function commitState(
  next: TimelineMarkersBeatState,
  shouldPersist: boolean,
  options?: { recordHistory?: boolean },
): TimelineMarkersBeatState {
  if (options?.recordHistory && next.projectId === currentState.projectId) {
    recordMarkerHistory(currentState.projectId, currentState.markers, next.markers);
  }
  currentState = next;
  if (shouldPersist) {
    persistSnapshot(next.projectId, {
      markers: next.markers,
      beatConfig: next.beatConfig,
    });
  }
  emitChange();
  return next;
}

export function getTimelineMarkersHistoryStatus(
  projectId: string = currentState.projectId,
): TimelineMarkerHistoryStatus {
  const entry = historyByProject.get(projectId.trim() || DEFAULT_MARKERS_PROJECT_ID);
  if (!entry) return EMPTY_MARKER_HISTORY_STATUS;
  return {
    canUndo: entry.past.length > 0,
    canRedo: entry.future.length > 0,
    undoCount: entry.past.length,
    redoCount: entry.future.length,
  };
}

export function useTimelineMarkersHistoryStatus(): TimelineMarkerHistoryStatus {
  const state = useTimelineMarkersState();
  return getTimelineMarkersHistoryStatus(state.projectId);
}

export function getTimelineMarkersState(): TimelineMarkersBeatState {
  return currentState;
}

export function subscribeTimelineMarkersState(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTimelineMarkersState(): TimelineMarkersBeatState {
  return useSyncExternalStore(
    subscribeTimelineMarkersState,
    getTimelineMarkersState,
    getTimelineMarkersState,
  );
}

export const timelineMarkersStoreActions = {
  activateProject(projectId: string): TimelineMarkersBeatState {
    const normalizedId = projectId.trim() || DEFAULT_MARKERS_PROJECT_ID;
    if (currentState.projectId === normalizedId) {
      return currentState;
    }
    const persisted = readPersistedTimelineMarkers(normalizedId);
    return commitState(
      {
        projectId: normalizedId,
        markers: persisted.markers,
        beatConfig: persisted.beatConfig,
        panelOpen: currentState.panelOpen,
      },
      false,
    );
  },

  setMarkers(markers: readonly TimelineMarker[]): TimelineMarkersBeatState {
    const sorted = sortMarkers(markers);
    return commitState(
      {
        ...currentState,
        markers: sorted,
      },
      true,
      { recordHistory: true },
    );
  },

  addMarker(
    draft: TimelineMarkerDraft,
    totalDurationMs?: number,
  ): { readonly state: TimelineMarkersBeatState; readonly added: TimelineMarker } {
    const { markers, added } = addMarkerPure(currentState.markers, draft, totalDurationMs);
    const state = commitState(
      {
        ...currentState,
        markers,
      },
      true,
      { recordHistory: true },
    );
    return { state, added };
  },

  updateMarker(
    markerId: string,
    patch: TimelineMarkerPatch,
    totalDurationMs?: number,
  ): TimelineMarkersBeatState {
    const markers = updateMarkerPure(currentState.markers, markerId, patch, totalDurationMs);
    return commitState(
      {
        ...currentState,
        markers,
      },
      true,
      { recordHistory: true },
    );
  },

  moveMarker(
    markerId: string,
    nextTimeMs: number,
    totalDurationMs?: number,
  ): TimelineMarkersBeatState {
    const markers = moveMarkerPure(currentState.markers, markerId, nextTimeMs, totalDurationMs);
    return commitState(
      {
        ...currentState,
        markers,
      },
      true,
      { recordHistory: true },
    );
  },

  removeMarker(markerId: string): TimelineMarkersBeatState {
    const markers = removeMarkerPure(currentState.markers, markerId);
    return commitState(
      {
        ...currentState,
        markers,
      },
      true,
      { recordHistory: true },
    );
  },

  batchRemoveMarkers(markerIds: ReadonlySet<string>): {
    readonly state: TimelineMarkersBeatState;
    readonly removedCount: number;
  } {
    const { markers, removedCount } = removeMarkersByIds(currentState.markers, markerIds);
    if (removedCount === 0) {
      return { state: currentState, removedCount: 0 };
    }
    const state = commitState(
      {
        ...currentState,
        markers,
      },
      true,
      { recordHistory: true },
    );
    return { state, removedCount };
  },

  shiftMarkers(
    targetIds: ReadonlySet<string> | null,
    deltaMs: number,
    totalDurationMs?: number,
  ): MarkerBatchShiftResult {
    const res = shiftMarkersTime(currentState.markers, targetIds, deltaMs, totalDurationMs);
    if (res.ok) {
      commitState({ ...currentState, markers: res.markers }, true, { recordHistory: true });
    }
    return res;
  },

  snapMarkers(
    targetIds: ReadonlySet<string> | null,
    totalDurationMs?: number,
  ): MarkerBatchSnapResult {
    const res = snapMarkersToBeatGrid(
      currentState.markers,
      targetIds,
      currentState.beatConfig,
      totalDurationMs,
    );
    if (res.ok) {
      commitState({ ...currentState, markers: res.markers }, true, { recordHistory: true });
    }
    return res;
  },

  importMarkersFromText(
    text: string,
    totalDurationMs?: number,
    options?: {
      readonly defaultColor?: TimelineMarker["color"];
      readonly treatYoutubeAsChapters?: boolean;
    },
  ): MarkerBatchImportResult {
    const res = parseMarkersFromText(text, {
      existingMarkers: currentState.markers,
      totalDurationMs,
      defaultColor: options?.defaultColor,
      treatYoutubeAsChapters: options?.treatYoutubeAsChapters,
    });
    if (res.addedCount > 0) {
      commitState({ ...currentState, markers: res.markers }, true, { recordHistory: true });
    }
    return res;
  },

  undo(): boolean {
    const entry = historyByProject.get(currentState.projectId);
    if (!entry || entry.past.length === 0) return false;
    const previous = entry.past[entry.past.length - 1];
    const nextPast = entry.past.slice(0, -1);
    const nextFuture = [cloneMarkerList(currentState.markers), ...entry.future].slice(
      0,
      MAX_TIMELINE_MARKER_HISTORY,
    );
    historyByProject.set(currentState.projectId, { past: nextPast, future: nextFuture });
    commitState(
      {
        ...currentState,
        markers: cloneMarkerList(previous),
      },
      true,
      { recordHistory: false },
    );
    return true;
  },

  redo(): boolean {
    const entry = historyByProject.get(currentState.projectId);
    if (!entry || entry.future.length === 0) return false;
    const next = entry.future[0];
    const nextFuture = entry.future.slice(1);
    const nextPast = [...entry.past, cloneMarkerList(currentState.markers)];
    if (nextPast.length > MAX_TIMELINE_MARKER_HISTORY) {
      nextPast.splice(0, nextPast.length - MAX_TIMELINE_MARKER_HISTORY);
    }
    historyByProject.set(currentState.projectId, { past: nextPast, future: nextFuture });
    commitState(
      {
        ...currentState,
        markers: cloneMarkerList(next),
      },
      true,
      { recordHistory: false },
    );
    return true;
  },

  getHistoryStatus(projectId?: string): TimelineMarkerHistoryStatus {
    return getTimelineMarkersHistoryStatus(projectId ?? currentState.projectId);
  },

  setBeatConfig(beatConfig: BeatGridConfig): TimelineMarkersBeatState {
    return commitState(
      {
        ...currentState,
        beatConfig: normalizeBeatGridConfig(beatConfig),
      },
      true,
    );
  },

  patchBeatConfig(patch: Partial<BeatGridConfig>): TimelineMarkersBeatState {
    return commitState(
      {
        ...currentState,
        beatConfig: normalizeBeatGridConfig({
          ...currentState.beatConfig,
          ...patch,
        }),
      },
      true,
    );
  },

  toggleBeatGrid(): TimelineMarkersBeatState {
    return commitState(
      {
        ...currentState,
        beatConfig: {
          ...currentState.beatConfig,
          enabled: !currentState.beatConfig.enabled,
        },
      },
      true,
    );
  },

  toggleSnapToBeat(): TimelineMarkersBeatState {
    return commitState(
      {
        ...currentState,
        beatConfig: {
          ...currentState.beatConfig,
          snapToBeat: !currentState.beatConfig.snapToBeat,
        },
      },
      true,
    );
  },

  setPanelOpen(open: boolean): TimelineMarkersBeatState {
    if (currentState.panelOpen === open) {
      return currentState;
    }
    return commitState(
      {
        ...currentState,
        panelOpen: open,
      },
      false,
    );
  },

  togglePanelOpen(): TimelineMarkersBeatState {
    return commitState(
      {
        ...currentState,
        panelOpen: !currentState.panelOpen,
      },
      false,
    );
  },

  hydrateFromStorage(projectId?: string): TimelineMarkersBeatState {
    const targetProjectId = projectId?.trim() || currentState.projectId;
    const persisted = readPersistedTimelineMarkers(targetProjectId);
    return commitState(
      {
        projectId: targetProjectId,
        markers: persisted.markers,
        beatConfig: persisted.beatConfig,
        panelOpen: currentState.panelOpen,
      },
      false,
    );
  },

  reset(options?: {
    readonly projectId?: string;
    readonly clearStorage?: boolean;
  }): TimelineMarkersBeatState {
    const targetProjectId = options?.projectId?.trim() || currentState.projectId;
    const clearStorage = options?.clearStorage ?? true;
    if (clearStorage) {
      const storage = getStorage();
      try {
        storage?.removeItem(getTimelineMarkersStorageKey(targetProjectId));
        if (targetProjectId !== DEFAULT_MARKERS_PROJECT_ID) {
          storage?.removeItem(getTimelineMarkersStorageKey(DEFAULT_MARKERS_PROJECT_ID));
        }
      } catch {
        // ignore storage errors
      }
    }
    historyByProject.clear();
    return commitState(
      {
        projectId: options?.projectId?.trim() || DEFAULT_MARKERS_PROJECT_ID,
        markers: [],
        beatConfig: createDefaultBeatGridConfig(),
        panelOpen: false,
      },
      false,
    );
  },
};
