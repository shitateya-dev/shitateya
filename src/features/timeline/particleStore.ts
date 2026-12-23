import { useSyncExternalStore } from "react";
import type { ParticleLayerDto } from "../../generated/bindings";
import {
  MAX_PARTICLE_DENSITY,
  type ParticleDensityOverrideSpec,
  type ParticleKind,
  type ParticleLayerDepth,
  type ParticleLayerSpec,
} from "./particleMath";
import { materializeOverridesForLayer, type ParticleRecipeParams } from "./particlePresetStore";

export interface ParticleIpcBridge {
  /** 同期成功時 `true`/`void`、失敗時は `false` を返すと直前の有効状態と Undo 履歴へ巻き戻す。 */
  upsertParticleLayer?: (layer: ParticleLayerSpec) => Promise<boolean | undefined>;
  removeParticleLayer?: (particleLayerId: string) => Promise<boolean | undefined>;
}

export interface ParticleStoreSnapshot {
  particleLayers: ParticleLayerSpec[];
  selectedId: string | null;
  canUndo: boolean;
  lastError: string | null;
}

interface HistoryEntry {
  opId: number;
  layers: ParticleLayerSpec[];
}

interface ActiveGesture {
  key: string;
  opId: number | null;
  hasRecorded: boolean;
}

let state: ParticleStoreSnapshot = {
  particleLayers: [],
  selectedId: null,
  canUndo: false,
  lastError: null,
};

let currentProjectId: string | null = null;
let historyPast: HistoryEntry[] = [];
let ipcBridge: ParticleIpcBridge | null = null;
let idCounter = 1;
let nextOpId = 1;
let mutationSeq = 0;
let sessionSeq = 0;
let lastErrorMutationId = 0;
let activeGesture: ActiveGesture | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function cloneLayers(list: ParticleLayerSpec[]): ParticleLayerSpec[] {
  return list.map((layer) => ({
    ...layer,
    densityOverrides: layer.densityOverrides.map((ov) => ({ ...ov })),
  }));
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.max(min, Math.min(max, v));
}

function normalizeOverride(ov: ParticleDensityOverrideSpec): ParticleDensityOverrideSpec {
  const startMs = Math.max(0, Math.round(ov.startMs));
  const endMs = Math.max(startMs + 100, Math.round(ov.endMs));
  return {
    id: ov.id,
    startMs,
    endMs,
    density: Math.round(clamp(ov.density, 0, MAX_PARTICLE_DENSITY)),
  };
}

function normalizeLayer(spec: ParticleLayerSpec): ParticleLayerSpec {
  return {
    ...spec,
    name: spec.name.trim() || (spec.kind === "rain" ? "雨" : "紙吹雪"),
    startMs: Math.max(0, Math.round(spec.startMs)),
    durationMs: Math.max(100, Math.round(spec.durationMs)),
    seed: Math.max(0, Math.round(spec.seed)) >>> 0,
    density: Math.round(clamp(spec.density, 0, MAX_PARTICLE_DENSITY)),
    angleDeg: clamp(spec.angleDeg, -75, 75),
    windSpeed: clamp(spec.windSpeed, -2, 2),
    sizePx: clamp(spec.sizePx, 1, 120),
    speed: clamp(spec.speed, 0.05, 6),
    opacity: clamp(spec.opacity, 0, 1),
    densityOverrides: spec.densityOverrides
      .map(normalizeOverride)
      .sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id)),
  };
}

export function particleLayerSpecToDto(spec: ParticleLayerSpec): ParticleLayerDto {
  return {
    id: spec.id,
    name: spec.name,
    enabled: spec.enabled,
    kind: spec.kind,
    depth: spec.depth,
    startMs: spec.startMs,
    durationMs: spec.durationMs,
    seed: spec.seed,
    density: spec.density,
    angleDeg: spec.angleDeg,
    windSpeed: spec.windSpeed,
    sizePx: spec.sizePx,
    speed: spec.speed,
    opacity: spec.opacity,
    colorHex: spec.colorHex,
    densityOverrides: spec.densityOverrides.map((ov) => ({
      id: ov.id,
      startMs: ov.startMs,
      endMs: ov.endMs,
      density: ov.density,
    })),
  };
}

export function particleLayerDtoToSpec(dto: ParticleLayerDto): ParticleLayerSpec {
  return {
    id: dto.id,
    name: dto.name,
    enabled: dto.enabled,
    kind: dto.kind,
    depth: dto.depth,
    startMs: dto.startMs,
    durationMs: dto.durationMs,
    seed: dto.seed,
    density: dto.density,
    angleDeg: dto.angleDeg ?? 12,
    windSpeed: dto.windSpeed ?? 0,
    sizePx: dto.sizePx ?? 12,
    speed: dto.speed ?? 1.15,
    opacity: dto.opacity ?? 0.85,
    colorHex: dto.colorHex,
    densityOverrides: (dto.densityOverrides ?? []).map((ov) => ({
      id: ov.id,
      startMs: ov.startMs,
      endMs: ov.endMs,
      density: ov.density,
    })),
  };
}

export function createPresetParticleLayer(
  kind: ParticleKind,
  depth: ParticleLayerDepth,
  startMs: number,
  durationMs: number,
  index: number,
): ParticleLayerSpec {
  const id = `particle_${Date.now().toString(36)}_${idCounter++}`;
  if (kind === "confetti") {
    return {
      id,
      name: depth === "behind" ? `奥の紙吹雪 ${index}` : `手前の紙吹雪 ${index}`,
      enabled: true,
      kind: "confetti",
      depth,
      startMs: Math.max(0, Math.round(startMs)),
      durationMs: Math.max(1000, Math.round(durationMs)),
      seed: 100 + index * 17,
      density: 45,
      angleDeg: 8,
      windSpeed: 0.15,
      sizePx: 14,
      speed: 0.42,
      opacity: 0.92,
      colorHex: "#fbbf24",
      densityOverrides: [],
    };
  }
  return {
    id,
    name: depth === "behind" ? `奥の雨 ${index}` : `手前の雨 ${index}`,
    enabled: true,
    kind: "rain",
    depth,
    startMs: Math.max(0, Math.round(startMs)),
    durationMs: Math.max(1000, Math.round(durationMs)),
    seed: 42 + index * 13,
    density: 80,
    angleDeg: 14,
    windSpeed: 0.1,
    sizePx: 18,
    speed: 1.25,
    opacity: 0.85,
    colorHex: "#bae6fd",
    densityOverrides: [],
  };
}

function layersEqual(a: ParticleLayerSpec[], b: ParticleLayerSpec[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const la = a[i];
    const lb = b[i];
    if (
      la.id !== lb.id ||
      la.name !== lb.name ||
      la.enabled !== lb.enabled ||
      la.kind !== lb.kind ||
      la.depth !== lb.depth ||
      la.startMs !== lb.startMs ||
      la.durationMs !== lb.durationMs ||
      la.seed !== lb.seed ||
      la.density !== lb.density ||
      la.angleDeg !== lb.angleDeg ||
      la.windSpeed !== lb.windSpeed ||
      la.sizePx !== lb.sizePx ||
      la.speed !== lb.speed ||
      la.opacity !== lb.opacity ||
      la.colorHex !== lb.colorHex ||
      la.densityOverrides.length !== lb.densityOverrides.length
    ) {
      return false;
    }
    for (let j = 0; j < la.densityOverrides.length; j += 1) {
      const oa = la.densityOverrides[j];
      const ob = lb.densityOverrides[j];
      if (
        oa.id !== ob.id ||
        oa.startMs !== ob.startMs ||
        oa.endMs !== ob.endMs ||
        oa.density !== ob.density
      ) {
        return false;
      }
    }
  }
  return true;
}

function pushUndoSnapshot(
  opId: number,
  snapshotLayers: ParticleLayerSpec[] = state.particleLayers,
): void {
  historyPast.push({ opId, layers: cloneLayers(snapshotLayers) });
  if (historyPast.length > 50) {
    historyPast.shift();
  }
}

function removeHistoryEntryByOpId(opId: number): void {
  const idx = historyPast.findIndex((entry) => entry.opId === opId);
  if (idx >= 0) {
    historyPast.splice(idx, 1);
  }
}

function recordSaveError(message: string, errorMutationId: number): void {
  lastErrorMutationId = Math.max(lastErrorMutationId, errorMutationId);
  state = { ...state, lastError: message };
  emit();
}

function clearErrorIfLatestSuccess(callMutationId: number): void {
  // Strictly greater than lastErrorMutationId so a sibling success from the same undo() cannot wipe a partial failure.
  if (state.lastError !== null && callMutationId > lastErrorMutationId) {
    state = { ...state, lastError: null };
    emit();
  }
}

function handleMutationIpcResult(
  promise: Promise<boolean | undefined> | undefined,
  params: {
    callMutationId: number;
    callSessionSeq: number;
    prevSnapshot: ParticleLayerSpec[];
    prevSelected: string | null;
    pushedOpId: number | null;
    errorMessage: string;
  },
): void {
  if (!promise) return;
  const { callMutationId, callSessionSeq, prevSnapshot, prevSelected, pushedOpId, errorMessage } =
    params;
  const onFailure = () => {
    if (callSessionSeq !== sessionSeq) return;
    if (callMutationId === mutationSeq) {
      if (pushedOpId !== null) {
        removeHistoryEntryByOpId(pushedOpId);
      }
      // If this rolled back the first change of an active gesture, reopen it so subsequent edits re-record cleanly.
      if (activeGesture && pushedOpId !== null && activeGesture.opId === pushedOpId) {
        activeGesture = { key: activeGesture.key, opId: null, hasRecorded: false };
      }
      lastErrorMutationId = Math.max(lastErrorMutationId, callMutationId);
      state = {
        particleLayers: prevSnapshot,
        selectedId: prevSelected,
        canUndo: historyPast.length > 0,
        lastError: errorMessage,
      };
      emit();
    } else if (callMutationId > 0) {
      // A newer mutation or undo already superseded this call; keep newer state and history intact.
      recordSaveError(errorMessage, callMutationId);
    }
  };
  void promise.then(
    (ok) => {
      if (callSessionSeq !== sessionSeq) return;
      if (ok === false) {
        onFailure();
      } else {
        clearErrorIfLatestSuccess(callMutationId);
      }
    },
    () => {
      onFailure();
    },
  );
}

function handleProjectScopedIpcFailure(
  promise: Promise<boolean | undefined> | undefined,
  callSessionSeq: number,
  callMutationId: number,
  errorMessage: string,
): void {
  if (!promise) return;
  void promise.then(
    (ok) => {
      if (callSessionSeq !== sessionSeq) return;
      if (ok === false) {
        recordSaveError(errorMessage, callMutationId);
      } else {
        clearErrorIfLatestSuccess(callMutationId);
      }
    },
    () => {
      if (callSessionSeq !== sessionSeq) return;
      recordSaveError(errorMessage, callMutationId);
    },
  );
}

export function getParticleStoreState(): ParticleStoreSnapshot {
  return state;
}

export function useParticleLayerState(): ParticleStoreSnapshot {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => state,
    () => state,
  );
}

export const particleStoreActions = {
  setIpcBridge(bridge: ParticleIpcBridge | null): void {
    ipcBridge = bridge;
  },

  reset(): void {
    currentProjectId = null;
    historyPast = [];
    activeGesture = null;
    sessionSeq += 1;
    mutationSeq += 1;
    lastErrorMutationId = mutationSeq;
    state = { particleLayers: [], selectedId: null, canUndo: false, lastError: null };
    emit();
  },

  clearLastError(): void {
    if (state.lastError === null) return;
    state = { ...state, lastError: null };
    emit();
  },

  hydrateFromTimeline(dtos: ParticleLayerDto[], projectId?: string | null): void {
    const normalizedProjectId = projectId ?? null;
    if (normalizedProjectId !== currentProjectId) {
      currentProjectId = normalizedProjectId;
      historyPast = [];
      activeGesture = null;
      sessionSeq += 1;
      mutationSeq += 1;
      lastErrorMutationId = mutationSeq;
      state = { ...state, lastError: null };
    }
    const nextList = dtos.map(particleLayerDtoToSpec);
    const nextSelected =
      state.selectedId && nextList.some((p) => p.id === state.selectedId)
        ? state.selectedId
        : (nextList[0]?.id ?? null);
    state = {
      particleLayers: nextList,
      selectedId: nextSelected,
      canUndo: historyPast.length > 0,
      lastError: state.lastError,
    };
    emit();
  },

  selectLayer(id: string | null): void {
    if (state.selectedId === id) return;
    state = { ...state, selectedId: id };
    emit();
  },

  addPreset(
    kind: ParticleKind,
    depth: ParticleLayerDepth,
    startMs: number,
    durationMs = 3000,
  ): ParticleLayerSpec {
    activeGesture = null;
    const prevSnapshot = cloneLayers(state.particleLayers);
    const prevSelected = state.selectedId;
    const opId = nextOpId++;
    const callMutationId = ++mutationSeq;
    const callSessionSeq = sessionSeq;
    pushUndoSnapshot(opId);
    const spec = normalizeLayer(
      createPresetParticleLayer(kind, depth, startMs, durationMs, state.particleLayers.length + 1),
    );
    const nextList = [...state.particleLayers, spec].sort(
      (a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id),
    );
    state = {
      particleLayers: nextList,
      selectedId: spec.id,
      canUndo: historyPast.length > 0,
      lastError: state.lastError,
    };
    emit();
    handleMutationIpcResult(ipcBridge?.upsertParticleLayer?.(spec), {
      callMutationId,
      callSessionSeq,
      prevSnapshot,
      prevSelected,
      pushedOpId: opId,
      errorMessage: "パーティクル層の追加を保存できませんでした。",
    });
    return spec;
  },

  beginHistoryGesture(gestureKey = "__legacy__"): void {
    if (activeGesture && activeGesture.key === gestureKey) return;
    // Do not push an empty snapshot yet; record lazily on the first normalized value change.
    activeGesture = { key: gestureKey, opId: null, hasRecorded: false };
  },

  endHistoryGesture(gestureKey?: string): void {
    if (!activeGesture) return;
    if (gestureKey !== undefined && activeGesture.key !== gestureKey) return;
    activeGesture = null;
  },

  upsertLayer(
    spec: ParticleLayerSpec,
    options?: { recordHistory?: boolean; gestureKey?: string },
  ): void {
    const gestureKey = options?.gestureKey;
    const prevSnapshot = cloneLayers(state.particleLayers);
    const prevSelected = state.selectedId;
    const normalized = normalizeLayer(spec);
    const exists = state.particleLayers.some((p) => p.id === normalized.id);
    const nextList = (
      exists
        ? state.particleLayers.map((p) => (p.id === normalized.id ? normalized : p))
        : [...state.particleLayers, normalized]
    ).sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));

    // Skip history push and IPC write when the normalized state did not actually change.
    if (layersEqual(state.particleLayers, nextList)) {
      if (state.selectedId !== normalized.id) {
        state = { ...state, selectedId: normalized.id };
        emit();
      }
      return;
    }

    let pushedOpId: number | null = null;
    if (gestureKey) {
      if (!activeGesture || activeGesture.key !== gestureKey) {
        activeGesture = { key: gestureKey, opId: null, hasRecorded: false };
      }
      if (!activeGesture.hasRecorded) {
        const opId = nextOpId++;
        pushUndoSnapshot(opId, prevSnapshot);
        activeGesture.opId = opId;
        activeGesture.hasRecorded = true;
        pushedOpId = opId;
      }
    } else if (options?.recordHistory === false && activeGesture) {
      // Legacy compatibility: beginHistoryGesture() followed by updateLayer(..., { recordHistory: false })
      if (!activeGesture.hasRecorded) {
        const opId = nextOpId++;
        pushUndoSnapshot(opId, prevSnapshot);
        activeGesture.opId = opId;
        activeGesture.hasRecorded = true;
        pushedOpId = opId;
      }
    } else if (options?.recordHistory ?? true) {
      activeGesture = null;
      const opId = nextOpId++;
      pushUndoSnapshot(opId, prevSnapshot);
      pushedOpId = opId;
    }

    const callMutationId = ++mutationSeq;
    const callSessionSeq = sessionSeq;
    state = {
      particleLayers: nextList,
      selectedId: normalized.id,
      canUndo: historyPast.length > 0,
      lastError: state.lastError,
    };
    emit();
    handleMutationIpcResult(ipcBridge?.upsertParticleLayer?.(normalized), {
      callMutationId,
      callSessionSeq,
      prevSnapshot,
      prevSelected,
      pushedOpId,
      errorMessage: "パーティクル設定の変更を保存できませんでした。",
    });
  },

  updateLayer(
    id: string,
    updater: (prev: ParticleLayerSpec) => ParticleLayerSpec,
    options?: { recordHistory?: boolean; gestureKey?: string },
  ): void {
    const current = state.particleLayers.find((p) => p.id === id);
    if (!current) return;
    particleStoreActions.upsertLayer(updater(current), options);
  },

  removeLayer(id: string): void {
    if (!state.particleLayers.some((p) => p.id === id)) return;
    activeGesture = null;
    const prevSnapshot = cloneLayers(state.particleLayers);
    const prevSelected = state.selectedId;
    const opId = nextOpId++;
    const callMutationId = ++mutationSeq;
    const callSessionSeq = sessionSeq;
    pushUndoSnapshot(opId);
    const nextList = state.particleLayers.filter((p) => p.id !== id);
    state = {
      particleLayers: nextList,
      selectedId: state.selectedId === id ? (nextList[0]?.id ?? null) : state.selectedId,
      canUndo: historyPast.length > 0,
      lastError: state.lastError,
    };
    emit();
    handleMutationIpcResult(ipcBridge?.removeParticleLayer?.(id), {
      callMutationId,
      callSessionSeq,
      prevSnapshot,
      prevSelected,
      pushedOpId: opId,
      errorMessage: "パーティクル層の削除を保存できませんでした。",
    });
  },

  addDensityOverride(layerId: string): void {
    const current = state.particleLayers.find((p) => p.id === layerId);
    if (!current) return;
    const mid = current.startMs + Math.round(current.durationMs * 0.5);
    const end = current.startMs + current.durationMs;
    const ov: ParticleDensityOverrideSpec = {
      id: `ov_${Date.now().toString(36)}_${idCounter++}`,
      startMs: mid,
      endMs: Math.max(mid + 100, end),
      density: Math.min(MAX_PARTICLE_DENSITY, Math.round(current.density * 2.2) + 20),
    };
    particleStoreActions.updateLayer(layerId, (prev) => ({
      ...prev,
      densityOverrides: [...prev.densityOverrides, ov],
    }));
  },

  updateDensityOverride(
    layerId: string,
    overrideId: string,
    patch: Partial<ParticleDensityOverrideSpec>,
  ): { ok: boolean; error?: string } {
    const layer = state.particleLayers.find((p) => p.id === layerId);
    const target = layer?.densityOverrides.find((ov) => ov.id === overrideId);
    if (!layer || !target) return { ok: false, error: "対象の区間が見つかりません。" };
    const nextStart = patch.startMs ?? target.startMs;
    const nextEnd = patch.endMs ?? target.endMs;
    const nextDensity = patch.density ?? target.density;
    if (!Number.isFinite(nextStart) || nextStart < 0) {
      return { ok: false, error: "開始時刻は 0 以上で入力してください。" };
    }
    if (!Number.isFinite(nextEnd) || nextEnd <= nextStart) {
      return { ok: false, error: "終了時刻は開始時刻より後にしてください。" };
    }
    if (!Number.isFinite(nextDensity) || nextDensity < 0 || nextDensity > MAX_PARTICLE_DENSITY) {
      return {
        ok: false,
        error: `粒数は 0〜${MAX_PARTICLE_DENSITY} の範囲で入力してください。`,
      };
    }
    particleStoreActions.updateLayer(layerId, (prev) => ({
      ...prev,
      densityOverrides: prev.densityOverrides.map((ov) =>
        ov.id === overrideId
          ? {
              ...ov,
              startMs: Math.round(nextStart),
              endMs: Math.round(nextEnd),
              density: Math.round(nextDensity),
            }
          : ov,
      ),
    }));
    return { ok: true };
  },

  removeDensityOverride(layerId: string, overrideId: string): void {
    particleStoreActions.updateLayer(layerId, (prev) => ({
      ...prev,
      densityOverrides: prev.densityOverrides.filter((ov) => ov.id !== overrideId),
    }));
  },

  duplicateLayer(layerId: string): ParticleLayerSpec | null {
    const source = state.particleLayers.find((p) => p.id === layerId);
    if (!source) return null;
    activeGesture = null;
    const prevSnapshot = cloneLayers(state.particleLayers);
    const prevSelected = state.selectedId;
    const opId = nextOpId++;
    const callMutationId = ++mutationSeq;
    const callSessionSeq = sessionSeq;
    pushUndoSnapshot(opId, prevSnapshot);

    const existingNames = new Set(state.particleLayers.map((p) => p.name.trim()));
    let nextName = `${source.name.trim()} コピー`;
    let suffix = 2;
    while (existingNames.has(nextName)) {
      nextName = `${source.name.trim()} コピー ${suffix}`;
      suffix += 1;
    }

    const cloned: ParticleLayerSpec = normalizeLayer({
      ...source,
      id: `particle_${Date.now().toString(36)}_${idCounter++}`,
      name: nextName,
      densityOverrides: source.densityOverrides.map((ov) => ({
        id: `ov_${Date.now().toString(36)}_${idCounter++}`,
        startMs: ov.startMs,
        endMs: ov.endMs,
        density: ov.density,
      })),
    });

    const nextList = [...state.particleLayers, cloned].sort(
      (a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id),
    );
    state = {
      particleLayers: nextList,
      selectedId: cloned.id,
      canUndo: historyPast.length > 0,
      lastError: state.lastError,
    };
    emit();
    handleMutationIpcResult(ipcBridge?.upsertParticleLayer?.(cloned), {
      callMutationId,
      callSessionSeq,
      prevSnapshot,
      prevSelected,
      pushedOpId: opId,
      errorMessage: "パーティクル層の複製を保存できませんでした。",
    });
    return cloned;
  },

  applyParamsToLayer(layerId: string, params: ParticleRecipeParams): boolean {
    const current = state.particleLayers.find((p) => p.id === layerId);
    if (!current) return false;
    const nextOverrides = materializeOverridesForLayer(
      params,
      current.startMs,
      current.durationMs,
      () => `ov_${Date.now().toString(36)}_${idCounter++}`,
    );
    particleStoreActions.updateLayer(layerId, (prev) => ({
      ...prev,
      kind: params.kind,
      depth: params.depth,
      seed: params.seed,
      density: params.density,
      angleDeg: params.angleDeg,
      windSpeed: params.windSpeed,
      sizePx: params.sizePx,
      speed: params.speed,
      opacity: params.opacity,
      colorHex: params.colorHex,
      densityOverrides: nextOverrides,
    }));
    return true;
  },

  addLayerFromParams(
    params: ParticleRecipeParams,
    startMs: number,
    durationMs = 3000,
    preferredName?: string,
  ): ParticleLayerSpec {
    activeGesture = null;
    const prevSnapshot = cloneLayers(state.particleLayers);
    const prevSelected = state.selectedId;
    const opId = nextOpId++;
    const callMutationId = ++mutationSeq;
    const callSessionSeq = sessionSeq;
    pushUndoSnapshot(opId, prevSnapshot);

    const safeStart = Math.max(0, Math.round(startMs));
    const safeDuration = Math.max(1000, Math.round(durationMs));
    const baseName =
      preferredName?.trim() ||
      (params.kind === "confetti"
        ? params.depth === "behind"
          ? "奥の紙吹雪"
          : "手前の紙吹雪"
        : params.depth === "behind"
          ? "奥の雨"
          : "手前の雨");
    const existingNames = new Set(state.particleLayers.map((p) => p.name.trim()));
    let nextName = baseName;
    let suffix = 2;
    while (existingNames.has(nextName)) {
      nextName = `${baseName} ${suffix}`;
      suffix += 1;
    }

    const created: ParticleLayerSpec = normalizeLayer({
      id: `particle_${Date.now().toString(36)}_${idCounter++}`,
      name: nextName,
      enabled: true,
      kind: params.kind,
      depth: params.depth,
      startMs: safeStart,
      durationMs: safeDuration,
      seed: params.seed,
      density: params.density,
      angleDeg: params.angleDeg,
      windSpeed: params.windSpeed,
      sizePx: params.sizePx,
      speed: params.speed,
      opacity: params.opacity,
      colorHex: params.colorHex,
      densityOverrides: materializeOverridesForLayer(
        params,
        safeStart,
        safeDuration,
        () => `ov_${Date.now().toString(36)}_${idCounter++}`,
      ),
    });

    const nextList = [...state.particleLayers, created].sort(
      (a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id),
    );
    state = {
      particleLayers: nextList,
      selectedId: created.id,
      canUndo: historyPast.length > 0,
      lastError: state.lastError,
    };
    emit();
    handleMutationIpcResult(ipcBridge?.upsertParticleLayer?.(created), {
      callMutationId,
      callSessionSeq,
      prevSnapshot,
      prevSelected,
      pushedOpId: opId,
      errorMessage: "レシピからのパーティクル層追加を保存できませんでした。",
    });
    return created;
  },

  undo(): boolean {
    activeGesture = null;
    const entry = historyPast.pop();
    if (!entry) return false;
    const prevList = entry.layers;
    const callMutationId = ++mutationSeq;
    const callSessionSeq = sessionSeq;
    const currentIds = new Set(state.particleLayers.map((p) => p.id));
    const prevIds = new Set(prevList.map((p) => p.id));
    const nextSelected =
      state.selectedId && prevIds.has(state.selectedId)
        ? state.selectedId
        : (prevList[0]?.id ?? null);
    state = {
      particleLayers: cloneLayers(prevList),
      selectedId: nextSelected,
      canUndo: historyPast.length > 0,
      lastError: state.lastError,
    };
    emit();
    if (ipcBridge) {
      for (const removedId of currentIds) {
        if (!prevIds.has(removedId)) {
          handleProjectScopedIpcFailure(
            ipcBridge.removeParticleLayer?.(removedId),
            callSessionSeq,
            callMutationId,
            "元に戻す操作の同期に失敗しました。",
          );
        }
      }
      for (const layer of prevList) {
        handleProjectScopedIpcFailure(
          ipcBridge.upsertParticleLayer?.(layer),
          callSessionSeq,
          callMutationId,
          "元に戻す操作の同期に失敗しました。",
        );
      }
    }
    return true;
  },
};
