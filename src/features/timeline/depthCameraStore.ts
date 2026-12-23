/**
 * 多層撮影（2.5D カメラ・奥行き配置・ピント移動）のフロントエンド状態ストア＆IPC ブリッジ同期。
 *
 * `TimelineSnapshotDto`（`.sht` 保存・再読込正本）と完全双方向同期し、
 * タイムラインの「演出」インスペクタ、広画面の「多層カメラスタジオ」モーダル、
 * 確認再生モニター（`ProgramMonitor` / `canvasRenderer`）で同じ設定を参照する。
 */

import { useSyncExternalStore } from "react";
import type {
  ClipDepthPlaneSpecDto,
  DepthCameraSpecDto_Deserialize,
  DepthCameraSpecDto_Serialize,
  EasingKindDto,
} from "../../generated/bindings";
import {
  buildDollyRackFocusPreset,
  buildLateralParallaxPreset,
  type ClipDepthPlaneConfig,
  clampNumber,
  createDefaultClipDepthPlaneConfig,
  createDefaultDepthCameraConfig,
  type DepthCameraConfig,
  type DepthCameraKeyframe,
  type DepthEasingKind,
  type DepthFocusKeyframe,
} from "./depthCameraMath";

export interface DepthCameraIpcBridge {
  setDepthCamera(config: DepthCameraConfig | null): Promise<void>;
  setClipDepthPlane(clipId: string, plane: ClipDepthPlaneConfig | null): Promise<void>;
}

export interface DepthCameraStoreState {
  projectId: string | null;
  camera: DepthCameraConfig;
  clipPlanes: Record<string, ClipDepthPlaneConfig>;
  studioModalOpen: boolean;
  selectedClipId: string | null;
}

const initialState = (): DepthCameraStoreState => ({
  projectId: null,
  camera: createDefaultDepthCameraConfig(),
  clipPlanes: {},
  studioModalOpen: false,
  selectedClipId: null,
});

let state: DepthCameraStoreState = initialState();
let ipcBridge: DepthCameraIpcBridge | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function normalizeCamera(raw?: Partial<DepthCameraConfig> | null): DepthCameraConfig {
  const base = createDefaultDepthCameraConfig();
  if (!raw || typeof raw !== "object") return base;
  const pos: [number, number, number] =
    Array.isArray(raw.cameraPosition) && raw.cameraPosition.length === 3
      ? [
          Number(raw.cameraPosition[0]) || 0,
          Number(raw.cameraPosition[1]) || 0,
          Number(raw.cameraPosition[2]) || base.cameraPosition[2],
        ]
      : base.cameraPosition;
  const target: [number, number, number] =
    Array.isArray(raw.cameraTarget) && raw.cameraTarget.length === 3
      ? [
          Number(raw.cameraTarget[0]) || 0,
          Number(raw.cameraTarget[1]) || 0,
          Number(raw.cameraTarget[2]) || 0,
        ]
      : base.cameraTarget;
  return {
    enabled: Boolean(raw.enabled),
    cameraPosition: pos,
    cameraTarget: target,
    cameraFovYDeg: clampNumber(raw.cameraFovYDeg ?? base.cameraFovYDeg, 1, 175),
    cameraRollDeg: clampNumber(raw.cameraRollDeg ?? base.cameraRollDeg, -180, 180),
    dofEnabled: raw.dofEnabled ?? base.dofEnabled,
    dofFocusDistance: clampNumber(raw.dofFocusDistance ?? base.dofFocusDistance, 0.1, 500),
    dofFocusRange: clampNumber(raw.dofFocusRange ?? base.dofFocusRange, 0.05, 200),
    dofBlurRadius: clampNumber(raw.dofBlurRadius ?? base.dofBlurRadius, 0, 24),
    dofFocusMode: raw.dofFocusMode ?? base.dofFocusMode,
    dofFocusTargetClipId: raw.dofFocusTargetClipId ?? null,
    cameraKeyframes: Array.isArray(raw.cameraKeyframes)
      ? raw.cameraKeyframes.map((kf) => ({
          timeMs: Math.max(0, Math.round(kf.timeMs)),
          position: [kf.position[0], kf.position[1], kf.position[2]],
          target: [kf.target[0], kf.target[1], kf.target[2]],
          fovYDeg: clampNumber(kf.fovYDeg, 1, 175),
          rollDeg: clampNumber(kf.rollDeg, -180, 180),
          easing: kf.easing ?? "linear",
        }))
      : [],
    focusKeyframes: Array.isArray(raw.focusKeyframes)
      ? raw.focusKeyframes.map((kf) => ({
          timeMs: Math.max(0, Math.round(kf.timeMs)),
          focusDistance: clampNumber(kf.focusDistance, 0.1, 500),
          focusRange: clampNumber(kf.focusRange, 0.05, 200),
          blurRadius: clampNumber(kf.blurRadius, 0, 24),
          focusTargetClipId: kf.focusTargetClipId ?? null,
          easing: kf.easing ?? "linear",
        }))
      : [],
  };
}

function normalizePlane(raw?: Partial<ClipDepthPlaneConfig> | null): ClipDepthPlaneConfig {
  const base = createDefaultClipDepthPlaneConfig();
  if (!raw || typeof raw !== "object") return base;
  return {
    enabled: raw.enabled ?? true,
    depthZ: clampNumber(raw.depthZ ?? base.depthZ, -50, 50),
    offsetX: clampNumber(raw.offsetX ?? base.offsetX, -20, 20),
    offsetY: clampNumber(raw.offsetY ?? base.offsetY, -20, 20),
    scale: clampNumber(raw.scale ?? base.scale, 0.05, 20),
    rotationXDeg: clampNumber(raw.rotationXDeg ?? base.rotationXDeg, -89, 89),
    rotationYDeg: clampNumber(raw.rotationYDeg ?? base.rotationYDeg, -89, 89),
    rotationZDeg: clampNumber(raw.rotationZDeg ?? base.rotationZDeg, -360, 360),
    autoScaleForDepth: raw.autoScaleForDepth ?? true,
  };
}

function areVec3Equal(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): boolean {
  return (
    Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6 && Math.abs(a[2] - b[2]) < 1e-6
  );
}

function areCamerasEqual(a: DepthCameraConfig, b: DepthCameraConfig): boolean {
  if (
    a.enabled !== b.enabled ||
    !areVec3Equal(a.cameraPosition, b.cameraPosition) ||
    !areVec3Equal(a.cameraTarget, b.cameraTarget) ||
    Math.abs(a.cameraFovYDeg - b.cameraFovYDeg) >= 1e-6 ||
    Math.abs(a.cameraRollDeg - b.cameraRollDeg) >= 1e-6 ||
    a.dofEnabled !== b.dofEnabled ||
    Math.abs(a.dofFocusDistance - b.dofFocusDistance) >= 1e-6 ||
    Math.abs(a.dofFocusRange - b.dofFocusRange) >= 1e-6 ||
    Math.abs(a.dofBlurRadius - b.dofBlurRadius) >= 1e-6 ||
    a.dofFocusMode !== b.dofFocusMode ||
    a.dofFocusTargetClipId !== b.dofFocusTargetClipId ||
    a.cameraKeyframes.length !== b.cameraKeyframes.length ||
    a.focusKeyframes.length !== b.focusKeyframes.length
  ) {
    return false;
  }
  for (let i = 0; i < a.cameraKeyframes.length; i += 1) {
    const ka = a.cameraKeyframes[i];
    const kb = b.cameraKeyframes[i];
    if (
      ka.timeMs !== kb.timeMs ||
      !areVec3Equal(ka.position, kb.position) ||
      !areVec3Equal(ka.target, kb.target) ||
      Math.abs(ka.fovYDeg - kb.fovYDeg) >= 1e-6 ||
      Math.abs(ka.rollDeg - kb.rollDeg) >= 1e-6 ||
      JSON.stringify(ka.easing) !== JSON.stringify(kb.easing)
    ) {
      return false;
    }
  }
  for (let i = 0; i < a.focusKeyframes.length; i += 1) {
    const ka = a.focusKeyframes[i];
    const kb = b.focusKeyframes[i];
    if (
      ka.timeMs !== kb.timeMs ||
      Math.abs(ka.focusDistance - kb.focusDistance) >= 1e-6 ||
      Math.abs(ka.focusRange - kb.focusRange) >= 1e-6 ||
      Math.abs(ka.blurRadius - kb.blurRadius) >= 1e-6 ||
      ka.focusTargetClipId !== kb.focusTargetClipId ||
      JSON.stringify(ka.easing) !== JSON.stringify(kb.easing)
    ) {
      return false;
    }
  }
  return true;
}

function arePlanesEqual(a: ClipDepthPlaneConfig, b: ClipDepthPlaneConfig): boolean {
  return (
    a.enabled === b.enabled &&
    Math.abs(a.depthZ - b.depthZ) < 1e-6 &&
    Math.abs(a.offsetX - b.offsetX) < 1e-6 &&
    Math.abs(a.offsetY - b.offsetY) < 1e-6 &&
    Math.abs(a.scale - b.scale) < 1e-6 &&
    Math.abs(a.rotationXDeg - b.rotationXDeg) < 1e-6 &&
    Math.abs(a.rotationYDeg - b.rotationYDeg) < 1e-6 &&
    Math.abs(a.rotationZDeg - b.rotationZDeg) < 1e-6 &&
    a.autoScaleForDepth === b.autoScaleForDepth
  );
}

function syncCameraToBridge(camera: DepthCameraConfig): void {
  if (!ipcBridge) return;
  void ipcBridge.setDepthCamera(camera);
}

function syncPlaneToBridge(clipId: string, plane: ClipDepthPlaneConfig | null): void {
  if (!ipcBridge) return;
  void ipcBridge.setClipDepthPlane(clipId, plane);
}

export function getDepthCameraState(): DepthCameraStoreState {
  return state;
}

export function subscribeDepthCamera(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDepthCameraState(): DepthCameraStoreState {
  return useSyncExternalStore(subscribeDepthCamera, getDepthCameraState, getDepthCameraState);
}

export const depthCameraStoreActions = {
  setIpcBridge(bridge: DepthCameraIpcBridge | null): void {
    ipcBridge = bridge;
  },

  reset(): void {
    state = initialState();
    emit();
  },

  hydrateFromTimeline(
    projectId: string | null,
    camera?: Partial<DepthCameraConfig> | null,
    clipPlanes?: Record<string, Partial<ClipDepthPlaneConfig>> | null,
  ): void {
    const normalizedPlanes: Record<string, ClipDepthPlaneConfig> = {};
    if (clipPlanes && typeof clipPlanes === "object") {
      for (const [clipId, rawPlane] of Object.entries(clipPlanes)) {
        if (rawPlane) {
          normalizedPlanes[clipId] = normalizePlane(rawPlane);
        }
      }
    }
    state = {
      ...state,
      projectId,
      camera: normalizeCamera(camera),
      clipPlanes: normalizedPlanes,
    };
    emit();
  },

  setStudioModalOpen(open: boolean): void {
    if (state.studioModalOpen === open) return;
    state = { ...state, studioModalOpen: open };
    emit();
  },

  selectClip(clipId: string | null): void {
    if (state.selectedClipId === clipId) return;
    state = { ...state, selectedClipId: clipId };
    emit();
  },

  updateCamera(patch: Partial<DepthCameraConfig>): void {
    const nextCamera = normalizeCamera({ ...state.camera, ...patch });
    if (areCamerasEqual(state.camera, nextCamera)) return;
    state = { ...state, camera: nextCamera };
    emit();
    syncCameraToBridge(nextCamera);
  },

  setEnabled(enabled: boolean): void {
    this.updateCamera({ enabled });
  },

  setClipPlane(clipId: string, plane: Partial<ClipDepthPlaneConfig> | null): void {
    if (!plane) {
      if (!Object.hasOwn(state.clipPlanes, clipId)) return;
      const nextPlanes = { ...state.clipPlanes };
      delete nextPlanes[clipId];
      state = { ...state, clipPlanes: nextPlanes };
      emit();
      syncPlaneToBridge(clipId, null);
      return;
    }
    const existing = state.clipPlanes[clipId];
    const merged = normalizePlane({
      ...(existing ?? createDefaultClipDepthPlaneConfig()),
      ...plane,
    });
    if (existing && arePlanesEqual(existing, merged)) return;
    state = { ...state, clipPlanes: { ...state.clipPlanes, [clipId]: merged } };
    emit();
    syncPlaneToBridge(clipId, merged);
  },

  upsertCameraKeyframe(kf: DepthCameraKeyframe): void {
    const rounded = Math.max(0, Math.round(kf.timeMs));
    const next = state.camera.cameraKeyframes.filter(
      (item) => Math.abs(item.timeMs - rounded) > 15,
    );
    next.push({ ...kf, timeMs: rounded });
    next.sort((a, b) => a.timeMs - b.timeMs);
    this.updateCamera({ cameraKeyframes: next });
  },

  removeCameraKeyframe(timeMs: number): void {
    const next = state.camera.cameraKeyframes.filter((item) => item.timeMs !== timeMs);
    this.updateCamera({ cameraKeyframes: next });
  },

  upsertFocusKeyframe(kf: DepthFocusKeyframe): void {
    const rounded = Math.max(0, Math.round(kf.timeMs));
    const next = state.camera.focusKeyframes.filter((item) => Math.abs(item.timeMs - rounded) > 15);
    next.push({ ...kf, timeMs: rounded });
    next.sort((a, b) => a.timeMs - b.timeMs);
    this.updateCamera({ focusKeyframes: next });
  },

  removeFocusKeyframe(timeMs: number): void {
    const next = state.camera.focusKeyframes.filter((item) => item.timeMs !== timeMs);
    this.updateCamera({ focusKeyframes: next });
  },

  applyThreeLayerAutoSetup(orderedClipIds: string[]): void {
    if (orderedClipIds.length === 0) return;
    const nextPlanes = { ...state.clipPlanes };
    const count = orderedClipIds.length;
    orderedClipIds.forEach((clipId, index) => {
      let depthZ = 0;
      if (count === 1) {
        depthZ = 0;
      } else if (count === 2) {
        depthZ = index === 0 ? -3.0 : 0.0;
      } else {
        // 最下トラック＝背景(-3.0)、中間＝人物(0.0)、最上トラック＝前景(+1.6)
        const ratio = index / (count - 1);
        depthZ = Number((-3.0 + ratio * 4.6).toFixed(2));
        if (count === 3 && index === 1) depthZ = 0.0;
      }
      const plane = createDefaultClipDepthPlaneConfig(depthZ);
      nextPlanes[clipId] = plane;
      syncPlaneToBridge(clipId, plane);
    });
    const subjectClipId =
      count >= 3 ? orderedClipIds[Math.floor(count / 2)] : orderedClipIds[count - 1];
    const nextCamera = normalizeCamera({
      ...state.camera,
      enabled: true,
      dofEnabled: true,
      dofFocusMode: "follow_clip",
      dofFocusTargetClipId: subjectClipId,
    });
    state = {
      ...state,
      camera: nextCamera,
      clipPlanes: nextPlanes,
      selectedClipId: subjectClipId,
    };
    emit();
    syncCameraToBridge(nextCamera);
  },

  applyLateralParallaxPreset(durationMs: number, subjectClipId: string | null): void {
    const preset = buildLateralParallaxPreset(durationMs, subjectClipId);
    this.updateCamera({
      enabled: true,
      ...preset,
    });
  },

  applyDollyRackFocusPreset(
    durationMs: number,
    subjectClipId: string | null,
    backgroundClipId: string | null,
  ): void {
    const preset = buildDollyRackFocusPreset(durationMs, subjectClipId, backgroundClipId);
    this.updateCamera({
      enabled: true,
      ...preset,
    });
  },
};

function easingToDto(easing: DepthEasingKind): EasingKindDto {
  if (typeof easing === "string") return easing;
  return {
    cubic_bezier: {
      x1: easing.cubic_bezier.x1,
      y1: easing.cubic_bezier.y1,
      x2: easing.cubic_bezier.x2,
      y2: easing.cubic_bezier.y2,
    },
  };
}

function easingFromDto(dto: EasingKindDto): DepthEasingKind {
  if (typeof dto === "string") return dto;
  return {
    cubic_bezier: {
      x1: dto.cubic_bezier.x1 ?? 0.42,
      y1: dto.cubic_bezier.y1 ?? 0,
      x2: dto.cubic_bezier.x2 ?? 0.58,
      y2: dto.cubic_bezier.y2 ?? 1,
    },
  };
}

export function depthCameraConfigToDto(config: DepthCameraConfig): DepthCameraSpecDto_Deserialize {
  return {
    enabled: config.enabled,
    cameraPosition: [...config.cameraPosition],
    cameraTarget: [...config.cameraTarget],
    cameraFovYDeg: config.cameraFovYDeg,
    cameraRollDeg: config.cameraRollDeg,
    dofEnabled: config.dofEnabled,
    dofFocusDistance: config.dofFocusDistance,
    dofFocusRange: config.dofFocusRange,
    dofBlurRadius: config.dofBlurRadius,
    dofFocusMode: config.dofFocusMode,
    dofFocusTargetClipId: config.dofFocusTargetClipId,
    cameraKeyframes: config.cameraKeyframes.map((kf) => ({
      timeMs: kf.timeMs,
      position: [...kf.position],
      target: [...kf.target],
      fovYDeg: kf.fovYDeg,
      rollDeg: kf.rollDeg,
      easing: easingToDto(kf.easing),
    })),
    focusKeyframes: config.focusKeyframes.map((kf) => ({
      timeMs: kf.timeMs,
      focusDistance: kf.focusDistance,
      focusRange: kf.focusRange,
      blurRadius: kf.blurRadius,
      focusTargetClipId: kf.focusTargetClipId ?? null,
      easing: easingToDto(kf.easing),
    })),
  };
}

export function depthCameraDtoToConfig(
  dto?: DepthCameraSpecDto_Serialize | null,
): DepthCameraConfig | null {
  if (!dto) return null;
  return normalizeCamera({
    enabled: dto.enabled,
    cameraPosition: [
      dto.cameraPosition[0] ?? 0,
      dto.cameraPosition[1] ?? 0,
      dto.cameraPosition[2] ?? 5,
    ],
    cameraTarget: [dto.cameraTarget[0] ?? 0, dto.cameraTarget[1] ?? 0, dto.cameraTarget[2] ?? 0],
    cameraFovYDeg: dto.cameraFovYDeg ?? 45,
    cameraRollDeg: dto.cameraRollDeg ?? 0,
    dofEnabled: dto.dofEnabled,
    dofFocusDistance: dto.dofFocusDistance ?? 5,
    dofFocusRange: dto.dofFocusRange ?? 1,
    dofBlurRadius: dto.dofBlurRadius ?? 6,
    dofFocusMode: dto.dofFocusMode,
    dofFocusTargetClipId: dto.dofFocusTargetClipId ?? null,
    cameraKeyframes: dto.cameraKeyframes.map((kf) => ({
      timeMs: kf.timeMs,
      position: [kf.position[0] ?? 0, kf.position[1] ?? 0, kf.position[2] ?? 5],
      target: [kf.target[0] ?? 0, kf.target[1] ?? 0, kf.target[2] ?? 0],
      fovYDeg: kf.fovYDeg ?? 45,
      rollDeg: kf.rollDeg ?? 0,
      easing: easingFromDto(kf.easing),
    })),
    focusKeyframes: dto.focusKeyframes.map((kf) => ({
      timeMs: kf.timeMs,
      focusDistance: kf.focusDistance ?? 5,
      focusRange: kf.focusRange ?? 1,
      blurRadius: kf.blurRadius ?? 6,
      focusTargetClipId: kf.focusTargetClipId ?? null,
      easing: easingFromDto(kf.easing),
    })),
  });
}

export function clipDepthPlaneConfigToDto(plane: ClipDepthPlaneConfig): ClipDepthPlaneSpecDto {
  return {
    enabled: plane.enabled,
    depthZ: plane.depthZ,
    offsetX: plane.offsetX,
    offsetY: plane.offsetY,
    scale: plane.scale,
    rotationXDeg: plane.rotationXDeg,
    rotationYDeg: plane.rotationYDeg,
    rotationZDeg: plane.rotationZDeg,
    autoScaleForDepth: plane.autoScaleForDepth,
  };
}

export function clipDepthPlaneDtoMapToRecord(
  raw?: Partial<Record<string, ClipDepthPlaneSpecDto>> | null,
): Record<string, ClipDepthPlaneConfig> {
  const out: Record<string, ClipDepthPlaneConfig> = {};
  if (!raw) return out;
  for (const [clipId, dto] of Object.entries(raw)) {
    if (!dto) continue;
    out[clipId] = normalizePlane({
      enabled: dto.enabled,
      depthZ: dto.depthZ ?? 0,
      offsetX: dto.offsetX ?? 0,
      offsetY: dto.offsetY ?? 0,
      scale: dto.scale ?? 1,
      rotationXDeg: dto.rotationXDeg ?? 0,
      rotationYDeg: dto.rotationYDeg ?? 0,
      rotationZDeg: dto.rotationZDeg ?? 0,
      autoScaleForDepth: dto.autoScaleForDepth,
    });
  }
  return out;
}
