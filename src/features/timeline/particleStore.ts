import { useSyncExternalStore } from "react";
import type { ParticleLayerDto } from "../../generated/bindings";
import {
  MAX_PARTICLE_DENSITY,
  type ParticleDensityOverrideSpec,
  type ParticleKind,
  type ParticleLayerDepth,
  type ParticleLayerSpec,
} from "./particleMath";

export interface ParticleIpcBridge {
  /** 同期成功時 `true`/`void`、失敗時は `false` を返すと直前の有効状態と Undo 履歴へ巻き戻す。 */
  upsertParticleLayer?: (layer: ParticleLayerSpec) => Promise<boolean | undefined>;
  removeParticleLayer?: (particleLayerId: string) => Promise<boolean | undefined>;
}

export interface ParticleStoreSnapshot {
  particleLayers: ParticleLayerSpec[];
  selectedId: string | null;
  canUndo: boolean;
}

let state: ParticleStoreSnapshot = {
  particleLayers: [],
  selectedId: null,
  canUndo: false,
};

let currentProjectId: string | null = null;
let historyPast: ParticleLayerSpec[][] = [];
let ipcBridge: ParticleIpcBridge | null = null;
let idCounter = 1;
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

function pushUndoSnapshot(): void {
  historyPast.push(cloneLayers(state.particleLayers));
  if (historyPast.length > 50) {
    historyPast.shift();
  }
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
    state = { particleLayers: [], selectedId: null, canUndo: false };
    emit();
  },

  hydrateFromTimeline(dtos: ParticleLayerDto[], projectId?: string | null): void {
    const normalizedProjectId = projectId ?? null;
    if (normalizedProjectId !== currentProjectId) {
      currentProjectId = normalizedProjectId;
      historyPast = [];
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
    const prevSnapshot = cloneLayers(state.particleLayers);
    const prevSelected = state.selectedId;
    pushUndoSnapshot();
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
    };
    emit();
    const promise = ipcBridge?.upsertParticleLayer?.(spec);
    if (promise) {
      void promise.then((ok) => {
        if (ok === false) {
          historyPast.pop();
          state = {
            particleLayers: prevSnapshot,
            selectedId: prevSelected,
            canUndo: historyPast.length > 0,
          };
          emit();
        }
      });
    }
    return spec;
  },

  beginHistoryGesture(): void {
    pushUndoSnapshot();
    state = { ...state, canUndo: historyPast.length > 0 };
    emit();
  },

  upsertLayer(spec: ParticleLayerSpec, options?: { recordHistory?: boolean }): void {
    const recordHistory = options?.recordHistory ?? true;
    const prevSnapshot = cloneLayers(state.particleLayers);
    const prevSelected = state.selectedId;
    if (recordHistory) {
      pushUndoSnapshot();
    }
    const normalized = normalizeLayer(spec);
    const exists = state.particleLayers.some((p) => p.id === normalized.id);
    const nextList = (
      exists
        ? state.particleLayers.map((p) => (p.id === normalized.id ? normalized : p))
        : [...state.particleLayers, normalized]
    ).sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
    state = {
      particleLayers: nextList,
      selectedId: normalized.id,
      canUndo: historyPast.length > 0,
    };
    emit();
    const promise = ipcBridge?.upsertParticleLayer?.(normalized);
    if (promise) {
      void promise.then((ok) => {
        if (ok === false) {
          if (recordHistory) historyPast.pop();
          state = {
            particleLayers: prevSnapshot,
            selectedId: prevSelected,
            canUndo: historyPast.length > 0,
          };
          emit();
        }
      });
    }
  },

  updateLayer(
    id: string,
    updater: (prev: ParticleLayerSpec) => ParticleLayerSpec,
    options?: { recordHistory?: boolean },
  ): void {
    const current = state.particleLayers.find((p) => p.id === id);
    if (!current) return;
    particleStoreActions.upsertLayer(updater(current), options);
  },

  removeLayer(id: string): void {
    if (!state.particleLayers.some((p) => p.id === id)) return;
    const prevSnapshot = cloneLayers(state.particleLayers);
    const prevSelected = state.selectedId;
    pushUndoSnapshot();
    const nextList = state.particleLayers.filter((p) => p.id !== id);
    state = {
      particleLayers: nextList,
      selectedId: state.selectedId === id ? (nextList[0]?.id ?? null) : state.selectedId,
      canUndo: historyPast.length > 0,
    };
    emit();
    const promise = ipcBridge?.removeParticleLayer?.(id);
    if (promise) {
      void promise.then((ok) => {
        if (ok === false) {
          historyPast.pop();
          state = {
            particleLayers: prevSnapshot,
            selectedId: prevSelected,
            canUndo: historyPast.length > 0,
          };
          emit();
        }
      });
    }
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

  undo(): boolean {
    const prevList = historyPast.pop();
    if (!prevList) return false;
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
    };
    emit();
    if (ipcBridge) {
      for (const removedId of currentIds) {
        if (!prevIds.has(removedId)) {
          void ipcBridge.removeParticleLayer?.(removedId);
        }
      }
      for (const layer of prevList) {
        void ipcBridge.upsertParticleLayer?.(layer);
      }
    }
    return true;
  },
};
