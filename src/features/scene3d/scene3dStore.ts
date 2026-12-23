import { useSyncExternalStore } from "react";
import {
  getLookDevShadingModeSpec,
  isLookDevShadingMode,
  type LookDevShadingMode,
} from "./lookDevShading";
import {
  buildThreeAngleCutKeyframes,
  cloneScene3DDepthOfField,
  createDefaultScene3DDepthOfField,
  getScene3DDofPreset,
  normalizeScene3DDepthOfField,
  type Scene3DDepthOfFieldConfig,
  type Scene3DDofPresetId,
} from "./scene3dDof";
import {
  cloneScene3DEnvironment,
  createDefaultScene3DEnvironment,
  createDefaultText3DExtrusionStyle,
  DEFAULT_TEXT3D_EXTRUSION_STYLE,
  getScene3DBackdropPreset,
  getStudioEnvPreset,
  normalizeScene3DEnvironment,
  normalizeText3DExtrusionStyle,
  type Scene3DBackdropPresetId,
  type Scene3DEnvironmentConfig,
  type StudioEnvPresetId,
  type Text3DExtrusionStyle,
} from "./scene3dEnvironment";
import {
  type AmbientLight3D,
  type Camera3D,
  type CameraKeyframe3D,
  clampNumber,
  cloneTransform3D,
  cloneVec3,
  computeFitCameraForObjects,
  computeMeshBounds,
  createCubeMesh,
  createCylinderMesh,
  createExtrudedText3DMesh,
  createPlaneMesh,
  createSphereMesh,
  DEFAULT_CAMERA_3D,
  DEFAULT_LIGHTING_RIG_3D,
  DEFAULT_MATERIAL_3D,
  DEFAULT_TRANSFORM_3D,
  type DirectionalLight3D,
  type EasingKind,
  evaluateCameraAtTime,
  evaluateObjectTransformAtTime,
  type LightingRig3D,
  type Material3D,
  type Mesh3D,
  normalizeMeshToBounds,
  type ObjectKeyframe3D,
  orbitCamera as orbitCameraMath,
  type PointLight3D,
  type PrimitiveKind,
  panCamera as panCameraMath,
  parseGlbMesh,
  parseGltfMesh,
  parseObjMesh,
  parseStlMesh,
  removeCameraKeyframe,
  removeObjectKeyframe,
  type Text3DOptions,
  type Transform3D,
  upsertCameraKeyframe,
  upsertObjectKeyframe,
  zoomCamera as zoomCameraMath,
} from "./scene3dMath";
import {
  buildMaterialPatchForPreset,
  type CameraMotionConfig,
  type CameraMotionEasing,
  type CameraMotionPresetId,
  cloneCameraMotionConfig,
  cloneCameraPoseSnapshot,
  createDefaultCameraMotionConfig,
  evaluateCameraMotionAtTime,
  getMaterialPreset3D,
  getStudioLightingRig,
  isCameraMotionEasing,
  isCameraMotionPresetId,
  isMaterialPreset3DId,
  isStudioLightingRigId,
  type MaterialPreset3DId,
  type StudioLightingRigId,
  snapshotCameraPose,
  studioLightingRigToLegacyLighting,
} from "./scene3dMotionLighting";
import type { Scene3DGizmoMode, Scene3DRenderObject } from "./scene3dRenderer";

export type Scene3DObjectKind =
  "primitive" | "text3d" | "imported_obj" | "imported_glb" | "imported_gltf" | "imported_stl";
export type Scene3DBackgroundMode = "studio" | "transparent" | "checker" | "image";
export type Scene3DCameraPreset = "perspective" | "front" | "top" | "side" | "hero";

export interface Scene3DObject {
  id: string;
  name: string;
  kind: Scene3DObjectKind;
  primitiveKind?: PrimitiveKind;
  sourceFileName?: string;
  textOptions?: Text3DOptions;
  visible: boolean;
  locked: boolean;
  mesh: Mesh3D;
  transform: Transform3D;
  material: Material3D;
  materialPreset?: MaterialPreset3DId;
  extrudeDepth?: number;
  sideShade?: number;
  rimGlow?: number;
  keyframes: ObjectKeyframe3D[];
}

export interface Scene3DState {
  objects: Scene3DObject[];
  selectedObjectId: string | null;
  camera: Camera3D;
  cameraKeyframes: CameraKeyframe3D[];
  cameraMotion: CameraMotionConfig;
  lighting: LightingRig3D;
  lightingRigId: StudioLightingRigId;
  useCustomLighting: boolean;
  environment: Scene3DEnvironmentConfig;
  dof: Scene3DDepthOfFieldConfig;
  defaultTextExtrusion: Text3DExtrusionStyle;
  timelineDurationMs: number;
  currentTimeMs: number;
  isPlaying: boolean;
  loopPlayback: boolean;
  showGrid: boolean;
  showGizmo: boolean;
  showWireframe: boolean;
  shadingMode: LookDevShadingMode;
  backgroundMode: Scene3DBackgroundMode;
  backgroundImageUrl: string | null;
  lastError: string | null;
  statusMessage: string;
}

export interface EvaluatedScene3DFrame {
  timeMs: number;
  camera: Camera3D;
  lighting: LightingRig3D;
  lightingRigId?: StudioLightingRigId;
  environment: Scene3DEnvironmentConfig;
  dof: Scene3DDepthOfFieldConfig;
  renderObjects: Scene3DRenderObject[];
}

export interface PersistedScene3DSnapshot {
  version: 2;
  lightingRigId: StudioLightingRigId;
  useCustomLighting: boolean;
  environment?: Scene3DEnvironmentConfig;
  dof?: Scene3DDepthOfFieldConfig;
  defaultTextExtrusion?: Text3DExtrusionStyle;
  camera: Camera3D;
  cameraKeyframes: CameraKeyframe3D[];
  cameraMotion: CameraMotionConfig;
  lighting: LightingRig3D;
  timelineDurationMs: number;
  currentTimeMs: number;
  loopPlayback: boolean;
  showGrid: boolean;
  showGizmo: boolean;
  showWireframe: boolean;
  shadingMode?: LookDevShadingMode;
  backgroundMode: Scene3DBackgroundMode;
  backgroundImageUrl: string | null;
  selectedObjectId: string | null;
  objects: Array<{
    id: string;
    name: string;
    kind: Scene3DObjectKind;
    primitiveKind?: PrimitiveKind;
    sourceFileName?: string;
    textOptions?: Text3DOptions;
    visible: boolean;
    locked: boolean;
    mesh: Mesh3D;
    transform: Transform3D;
    material: Material3D;
    materialPreset?: MaterialPreset3DId;
    extrudeDepth?: number;
    sideShade?: number;
    rimGlow?: number;
    keyframes: ObjectKeyframe3D[];
  }>;
}

const DEFAULT_TEXT3D_OPTIONS: Text3DOptions = {
  text: "SHITATEYA",
  depth: 0.34,
  height: 0.95,
  letterSpacing: 0.16,
};

let nextObjectCounter = 1;

function allocateObjectId(prefix: string): string {
  const id = `${prefix}-${nextObjectCounter}`;
  nextObjectCounter += 1;
  return id;
}

function createPrimitiveMesh(kind: Exclude<PrimitiveKind, "text3d">): Mesh3D {
  if (kind === "sphere") return createSphereMesh();
  if (kind === "plane") return createPlaneMesh();
  if (kind === "cylinder") return createCylinderMesh();
  return createCubeMesh();
}

/**
 * 既存の 3D 立体文字と空間的に重ならない配置座標を算出する。
 * 既存テキストのワールド Y 範囲を検査し、十分な余白を確保した上方へ配置する。
 */
export function resolveNonOverlappingText3DPosition(
  existingObjects: readonly Scene3DObject[],
  newMesh: Mesh3D,
): { x: number; y: number; z: number } {
  const defaultPos = { x: 0, y: 1.05, z: 0 };
  const existingTexts = existingObjects.filter((obj) => obj.kind === "text3d");
  if (existingTexts.length === 0) {
    return defaultPos;
  }

  const newBounds = computeMeshBounds(newMesh);
  const newHalfH = Math.max(0.2, newBounds.size.y / 2);
  const verticalGap = 0.42;

  let candidateY = defaultPos.y;
  const maxIterations = existingTexts.length + 2;
  for (let iter = 0; iter < maxIterations; iter += 1) {
    let blockerTopY: number | null = null;
    for (const existing of existingTexts) {
      const eb = computeMeshBounds(existing.mesh);
      const scaleY = Math.abs(existing.transform.scale.y);
      const exMinY = existing.transform.position.y + eb.min.y * scaleY;
      const exMaxY = existing.transform.position.y + eb.max.y * scaleY;
      const newMinY = candidateY - newHalfH;
      const newMaxY = candidateY + newHalfH;
      const overlapsY =
        newMinY < exMaxY + verticalGap * 0.5 && newMaxY > exMinY - verticalGap * 0.5;
      if (overlapsY) {
        blockerTopY = blockerTopY === null ? exMaxY : Math.max(blockerTopY, exMaxY);
      }
    }
    if (blockerTopY === null) {
      break;
    }
    candidateY = Number((blockerTopY + verticalGap + newHalfH).toFixed(2));
  }

  return { x: 0, y: candidateY, z: 0.15 };
}

function createInitialScene3DState(): Scene3DState {
  nextObjectCounter = 1;

  const titleOptions: Text3DOptions = { ...DEFAULT_TEXT3D_OPTIONS };
  const titleObj: Scene3DObject = {
    id: allocateObjectId("text3d"),
    name: "3D タイトル (SHITATEYA)",
    kind: "text3d",
    primitiveKind: "text3d",
    textOptions: titleOptions,
    visible: true,
    locked: false,
    mesh: createExtrudedText3DMesh(titleOptions),
    transform: {
      position: { x: 0, y: 1.05, z: 0 },
      rotationDeg: { x: 0, y: -8, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    material: {
      ...DEFAULT_MATERIAL_3D,
      baseColorHex: "#e8eef8",
      metallic: 0.42,
      roughness: 0.28,
    },
    extrudeDepth: DEFAULT_TEXT3D_EXTRUSION_STYLE.extrudeDepth,
    sideShade: DEFAULT_TEXT3D_EXTRUSION_STYLE.sideShade,
    rimGlow: DEFAULT_TEXT3D_EXTRUSION_STYLE.rimGlow,
    keyframes: [],
  };

  const stageCube: Scene3DObject = {
    id: allocateObjectId("mesh"),
    name: "ステージ立方体",
    kind: "primitive",
    primitiveKind: "cube",
    visible: true,
    locked: false,
    mesh: createCubeMesh(1.1),
    transform: {
      position: { x: 0, y: 0.15, z: 0 },
      rotationDeg: { x: 0, y: 24, z: 0 },
      scale: { x: 2.8, y: 0.28, z: 1.4 },
    },
    material: {
      ...DEFAULT_MATERIAL_3D,
      baseColorHex: "#3e649e",
      metallic: 0.35,
      roughness: 0.44,
    },
    keyframes: [],
  };

  return {
    objects: [stageCube, titleObj],
    selectedObjectId: titleObj.id,
    camera: {
      ...DEFAULT_CAMERA_3D,
      target: cloneVec3(DEFAULT_CAMERA_3D.target),
    },
    cameraKeyframes: [],
    cameraMotion: createDefaultCameraMotionConfig(),
    lighting: {
      ambient: { ...DEFAULT_LIGHTING_RIG_3D.ambient },
      directional: {
        ...DEFAULT_LIGHTING_RIG_3D.directional,
        direction: cloneVec3(DEFAULT_LIGHTING_RIG_3D.directional.direction),
      },
      point: {
        ...DEFAULT_LIGHTING_RIG_3D.point,
        position: cloneVec3(DEFAULT_LIGHTING_RIG_3D.point.position),
      },
    },
    lightingRigId: "three_point",
    useCustomLighting: false,
    environment: createDefaultScene3DEnvironment(),
    dof: createDefaultScene3DDepthOfField(),
    defaultTextExtrusion: createDefaultText3DExtrusionStyle(),
    timelineDurationMs: 6000,
    currentTimeMs: 0,
    isPlaying: false,
    loopPlayback: true,
    showGrid: true,
    showGizmo: true,
    showWireframe: false,
    shadingMode: "pbr",
    backgroundMode: "studio",
    backgroundImageUrl: null,
    lastError: null,
    statusMessage: "3D 空間スタジオ準備完了",
  };
}

export interface Scene3DHistoryStatus {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoCount: number;
  readonly redoCount: number;
  readonly lastUndoLabel: string | null;
  readonly lastRedoLabel: string | null;
}

const MAX_SCENE3D_HISTORY = 60;

interface Scene3DHistoryEntry {
  readonly label: string;
  readonly state: Scene3DState;
}

function cloneScene3DObjectForHistory(obj: Scene3DObject): Scene3DObject {
  return {
    ...obj,
    textOptions: obj.textOptions ? { ...obj.textOptions } : undefined,
    transform: cloneTransform3D(obj.transform),
    material: { ...obj.material },
    keyframes: obj.keyframes.map((kf) => ({
      ...kf,
      transform: cloneTransform3D(kf.transform),
    })),
  };
}

function cloneScene3DStateForHistory(src: Scene3DState): Scene3DState {
  return {
    ...src,
    objects: src.objects.map(cloneScene3DObjectForHistory),
    camera: {
      ...src.camera,
      target: cloneVec3(src.camera.target),
    },
    cameraKeyframes: src.cameraKeyframes.map((kf) => ({
      ...kf,
      target: cloneVec3(kf.target),
    })),
    cameraMotion: cloneCameraMotionConfig(src.cameraMotion),
    lighting: {
      ambient: { ...src.lighting.ambient },
      directional: {
        ...src.lighting.directional,
        direction: cloneVec3(src.lighting.directional.direction),
      },
      point: {
        ...src.lighting.point,
        position: cloneVec3(src.lighting.point.position),
      },
    },
    environment: cloneScene3DEnvironment(src.environment),
    dof: cloneScene3DDepthOfField(src.dof),
    defaultTextExtrusion: normalizeText3DExtrusionStyle(src.defaultTextExtrusion),
    isPlaying: false,
  };
}

let state: Scene3DState = createInitialScene3DState();
let gizmoMode: Scene3DGizmoMode = "translate";
let pastHistory: Scene3DHistoryEntry[] = [];
let futureHistory: Scene3DHistoryEntry[] = [];
let activeTransaction: Scene3DHistoryEntry | null = null;
let cachedHistoryStatus: Scene3DHistoryStatus = {
  canUndo: false,
  canRedo: false,
  undoCount: 0,
  redoCount: 0,
  lastUndoLabel: null,
  lastRedoLabel: null,
};
const listeners = new Set<() => void>();

function refreshHistoryStatus(): void {
  cachedHistoryStatus = {
    canUndo: pastHistory.length > 0,
    canRedo: futureHistory.length > 0,
    undoCount: pastHistory.length,
    redoCount: futureHistory.length,
    lastUndoLabel: pastHistory[pastHistory.length - 1]?.label ?? null,
    lastRedoLabel: futureHistory[futureHistory.length - 1]?.label ?? null,
  };
}

function clearHistory(): void {
  pastHistory = [];
  futureHistory = [];
  activeTransaction = null;
  refreshHistoryStatus();
}

function pushUndoEntry(label: string, beforeState: Scene3DState): void {
  pastHistory = [...pastHistory.slice(-(MAX_SCENE3D_HISTORY - 1)), { label, state: beforeState }];
  futureHistory = [];
  refreshHistoryStatus();
}

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setState(updater: (prev: Scene3DState) => Scene3DState): void {
  state = updater(state);
  emitChange();
}

function setStateWithHistory(label: string, updater: (prev: Scene3DState) => Scene3DState): void {
  const prevSnapshot = activeTransaction ? null : cloneScene3DStateForHistory(state);
  const next = updater(state);
  if (next === state) {
    return;
  }
  if (prevSnapshot) {
    pushUndoEntry(label, prevSnapshot);
  }
  state = next;
  emitChange();
}

export function getScene3DState(): Scene3DState {
  return state;
}

export function getScene3DGizmoMode(): Scene3DGizmoMode {
  return gizmoMode;
}

export function getScene3DHistoryStatus(): Scene3DHistoryStatus {
  return cachedHistoryStatus;
}

export function subscribeScene3D(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useScene3DState(): Scene3DState {
  return useSyncExternalStore(subscribeScene3D, getScene3DState, getScene3DState);
}

export function useScene3DGizmoMode(): Scene3DGizmoMode {
  return useSyncExternalStore(subscribeScene3D, getScene3DGizmoMode, getScene3DGizmoMode);
}

export function useScene3DHistoryStatus(): Scene3DHistoryStatus {
  return useSyncExternalStore(subscribeScene3D, getScene3DHistoryStatus, getScene3DHistoryStatus);
}

/**
 * タイムライン・シーン内のユニークなキーフレーム時刻一覧を昇順で返す。
 */
export function collectSortedScene3DKeyframeTimes(sceneState: Scene3DState = state): number[] {
  const selectedObj = sceneState.objects.find((o) => o.id === sceneState.selectedObjectId) ?? null;
  const times = new Set<number>();
  for (const kf of sceneState.cameraKeyframes) {
    times.add(Math.round(kf.timeMs));
  }
  if (selectedObj) {
    for (const kf of selectedObj.keyframes) {
      times.add(Math.round(kf.timeMs));
    }
  }
  return Array.from(times).sort((a, b) => a - b);
}

/**
 * 指定時刻における 3D カメラと各 3D オブジェクトの補間済みフレーム状態を返す。
 */
export function evaluateScene3DAtTime(
  sceneState: Scene3DState,
  timeMs?: number,
): EvaluatedScene3DFrame {
  const effectiveTime = clampNumber(
    timeMs ?? sceneState.currentTimeMs,
    0,
    Math.max(100, sceneState.timelineDurationMs),
  );
  const keyframedCamera = evaluateCameraAtTime(
    sceneState.camera,
    sceneState.cameraKeyframes,
    effectiveTime,
  );
  const evaluatedCamera =
    sceneState.cameraMotion && sceneState.cameraMotion.presetId !== "static"
      ? evaluateCameraMotionAtTime(keyframedCamera, sceneState.cameraMotion, effectiveTime / 1000)
      : keyframedCamera;
  const renderObjects: Scene3DRenderObject[] = sceneState.objects.map((obj) => ({
    id: obj.id,
    name: obj.name,
    kind: obj.kind,
    visible: obj.visible,
    selected: obj.id === sceneState.selectedObjectId,
    mesh: obj.mesh,
    transform: evaluateObjectTransformAtTime(obj.transform, obj.keyframes, effectiveTime),
    material: obj.material,
    materialPreset: obj.materialPreset,
    extrudeDepth: obj.extrudeDepth,
    sideShade: obj.sideShade,
    rimGlow: obj.rimGlow,
  }));

  return {
    timeMs: effectiveTime,
    camera: evaluatedCamera,
    lighting: sceneState.lighting,
    lightingRigId: sceneState.useCustomLighting ? undefined : sceneState.lightingRigId,
    environment: cloneScene3DEnvironment(sceneState.environment),
    dof: cloneScene3DDepthOfField(sceneState.dof),
    renderObjects,
  };
}

/**
 * 現在の 3D シーン状態を永続化用スナップショットへシリアライズする。
 */
export function exportScene3DStateSnapshot(
  sceneState: Scene3DState = state,
): PersistedScene3DSnapshot {
  return {
    version: 2,
    lightingRigId: sceneState.lightingRigId,
    useCustomLighting: sceneState.useCustomLighting,
    environment: cloneScene3DEnvironment(sceneState.environment),
    dof: cloneScene3DDepthOfField(sceneState.dof),
    defaultTextExtrusion: normalizeText3DExtrusionStyle(sceneState.defaultTextExtrusion),
    camera: {
      ...sceneState.camera,
      target: cloneVec3(sceneState.camera.target),
    },
    cameraKeyframes: sceneState.cameraKeyframes.map((kf) => ({
      ...kf,
      target: cloneVec3(kf.target),
      hold: Boolean(kf.hold),
    })),
    cameraMotion: cloneCameraMotionConfig(sceneState.cameraMotion),
    lighting: {
      ambient: { ...sceneState.lighting.ambient },
      directional: {
        ...sceneState.lighting.directional,
        direction: cloneVec3(sceneState.lighting.directional.direction),
      },
      point: {
        ...sceneState.lighting.point,
        position: cloneVec3(sceneState.lighting.point.position),
      },
    },
    timelineDurationMs: sceneState.timelineDurationMs,
    currentTimeMs: sceneState.currentTimeMs,
    loopPlayback: sceneState.loopPlayback,
    showGrid: sceneState.showGrid,
    showGizmo: sceneState.showGizmo,
    showWireframe: sceneState.showWireframe,
    shadingMode: sceneState.shadingMode,
    backgroundMode: sceneState.backgroundMode,
    backgroundImageUrl: sceneState.backgroundImageUrl,
    selectedObjectId: sceneState.selectedObjectId,
    objects: sceneState.objects.map((obj) => ({
      id: obj.id,
      name: obj.name,
      kind: obj.kind,
      primitiveKind: obj.primitiveKind,
      sourceFileName: obj.sourceFileName,
      textOptions: obj.textOptions ? { ...obj.textOptions } : undefined,
      visible: obj.visible,
      locked: obj.locked,
      mesh: {
        name: obj.mesh.name,
        vertices: obj.mesh.vertices.map((v) => cloneVec3(v)),
        triangles: obj.mesh.triangles.map(([a, b, c]) => [a, b, c] as const),
      },
      transform: cloneTransform3D(obj.transform),
      material: { ...obj.material },
      materialPreset: obj.materialPreset,
      extrudeDepth: obj.extrudeDepth,
      sideShade: obj.sideShade,
      rimGlow: obj.rimGlow,
      keyframes: obj.keyframes.map((kf) => ({
        ...kf,
        transform: cloneTransform3D(kf.transform),
      })),
    })),
  };
}

/**
 * 保存済みシーン（旧バージョンの lightingRigId / materialPreset / cameraMotion 欠落データ含む）を
 * 安全に現行 `Scene3DState` へ復元する。
 */
export function hydrateScene3DStateSnapshot(
  raw: Partial<Scene3DState> | Partial<PersistedScene3DSnapshot> | null | undefined,
): Scene3DState {
  const base = createInitialScene3DState();
  if (!raw || typeof raw !== "object") {
    return base;
  }

  const lightingRigId: StudioLightingRigId = isStudioLightingRigId(raw.lightingRigId)
    ? raw.lightingRigId
    : "three_point";

  const rawMotion = raw.cameraMotion;
  const defaultMotion = createDefaultCameraMotionConfig();
  const motionDurationSec = clampNumber(
    typeof rawMotion?.durationSec === "number" ? rawMotion.durationSec : defaultMotion.durationSec,
    0.5,
    120,
  );
  const cameraMotion: CameraMotionConfig = {
    presetId: isCameraMotionPresetId(rawMotion?.presetId)
      ? rawMotion.presetId
      : defaultMotion.presetId,
    durationSec: motionDurationSec,
    easing: isCameraMotionEasing(rawMotion?.easing) ? rawMotion.easing : defaultMotion.easing,
    keyframeA: cloneCameraPoseSnapshot(rawMotion?.keyframeA ?? null),
    keyframeB: cloneCameraPoseSnapshot(rawMotion?.keyframeB ?? null),
    currentTimeSec: clampNumber(
      typeof rawMotion?.currentTimeSec === "number" ? rawMotion.currentTimeSec : 0,
      0,
      motionDurationSec,
    ),
  };

  const timelineDurationMs = clampNumber(
    typeof raw.timelineDurationMs === "number"
      ? Math.round(raw.timelineDurationMs)
      : base.timelineDurationMs,
    500,
    120000,
  );
  const currentTimeMs = clampNumber(
    typeof raw.currentTimeMs === "number"
      ? Math.round(raw.currentTimeMs)
      : Math.round(cameraMotion.currentTimeSec * 1000),
    0,
    timelineDurationMs,
  );

  const environment = normalizeScene3DEnvironment(raw.environment);
  const dof = normalizeScene3DDepthOfField(raw.dof);
  const defaultTextExtrusion = normalizeText3DExtrusionStyle(raw.defaultTextExtrusion);

  const objects: Scene3DObject[] = Array.isArray(raw.objects)
    ? raw.objects.map((obj) => {
        const textExt =
          obj.kind === "text3d"
            ? normalizeText3DExtrusionStyle({
                extrudeDepth: obj.extrudeDepth,
                sideShade: obj.sideShade,
                rimGlow: obj.rimGlow,
              })
            : null;
        return {
          ...obj,
          transform: cloneTransform3D(obj.transform),
          material: { ...DEFAULT_MATERIAL_3D, ...obj.material },
          materialPreset: isMaterialPreset3DId(obj.materialPreset) ? obj.materialPreset : undefined,
          textOptions: obj.textOptions ? { ...obj.textOptions } : undefined,
          extrudeDepth: textExt ? textExt.extrudeDepth : undefined,
          sideShade: textExt ? textExt.sideShade : undefined,
          rimGlow: textExt ? textExt.rimGlow : undefined,
          keyframes: Array.isArray(obj.keyframes)
            ? obj.keyframes.map((kf) => ({
                ...kf,
                transform: cloneTransform3D(kf.transform),
              }))
            : [],
        };
      })
    : base.objects;

  return {
    ...base,
    objects,
    selectedObjectId:
      raw.selectedObjectId !== undefined
        ? raw.selectedObjectId
        : (objects[objects.length - 1]?.id ?? null),
    camera: raw.camera
      ? {
          ...base.camera,
          ...raw.camera,
          target: cloneVec3(raw.camera.target ?? base.camera.target),
        }
      : base.camera,
    cameraKeyframes: Array.isArray(raw.cameraKeyframes)
      ? raw.cameraKeyframes.map((kf) => ({
          ...kf,
          target: cloneVec3(kf.target),
          hold: Boolean(kf.hold),
        }))
      : [],
    cameraMotion: {
      ...cameraMotion,
      currentTimeSec: Number((currentTimeMs / 1000).toFixed(4)),
    },
    lighting: raw.lighting
      ? {
          ambient: { ...base.lighting.ambient, ...raw.lighting.ambient },
          directional: {
            ...base.lighting.directional,
            ...raw.lighting.directional,
            direction: cloneVec3(
              raw.lighting.directional?.direction ?? base.lighting.directional.direction,
            ),
          },
          point: {
            ...base.lighting.point,
            ...raw.lighting.point,
            position: cloneVec3(raw.lighting.point?.position ?? base.lighting.point.position),
          },
        }
      : studioLightingRigToLegacyLighting(getStudioLightingRig(lightingRigId)),
    lightingRigId,
    useCustomLighting: Boolean(raw.useCustomLighting),
    environment,
    dof,
    defaultTextExtrusion,
    timelineDurationMs,
    currentTimeMs,
    isPlaying: false,
    loopPlayback: raw.loopPlayback ?? base.loopPlayback,
    showGrid: raw.showGrid ?? base.showGrid,
    showGizmo: raw.showGizmo ?? base.showGizmo,
    showWireframe: raw.showWireframe ?? base.showWireframe,
    shadingMode: isLookDevShadingMode(raw.shadingMode)
      ? raw.shadingMode
      : raw.showWireframe
        ? "wireframe"
        : base.shadingMode,
    backgroundMode: raw.backgroundMode ?? base.backgroundMode,
    backgroundImageUrl:
      raw.backgroundImageUrl !== undefined ? raw.backgroundImageUrl : base.backgroundImageUrl,
    lastError: null,
    statusMessage: "3D シーンを復元しました",
  };
}

export const scene3dActions = {
  reset(): void {
    state = createInitialScene3DState();
    gizmoMode = "translate";
    clearHistory();
    emitChange();
  },

  setGizmoMode(mode: Scene3DGizmoMode): void {
    if (gizmoMode === mode) return;
    gizmoMode = mode;
    const label = mode === "translate" ? "移動" : mode === "rotate" ? "回転" : "拡大縮小";
    setState((prev) => ({
      ...prev,
      statusMessage: `操作ギズモを「${label}」モードへ切り替えました`,
    }));
  },

  beginHistoryTransaction(label: string): void {
    if (!activeTransaction) {
      activeTransaction = { label, state: cloneScene3DStateForHistory(state) };
    }
  },

  endHistoryTransaction(): void {
    if (!activeTransaction) return;
    const tx = activeTransaction;
    activeTransaction = null;
    if (tx.state !== state) {
      const before = JSON.stringify(exportScene3DStateSnapshot(tx.state));
      const after = JSON.stringify(exportScene3DStateSnapshot(state));
      if (before !== after) {
        pushUndoEntry(tx.label, tx.state);
        emitChange();
      }
    }
  },

  cancelHistoryTransaction(): boolean {
    if (!activeTransaction) return false;
    const tx = activeTransaction;
    activeTransaction = null;
    state = {
      ...cloneScene3DStateForHistory(tx.state),
      isPlaying: false,
    };
    refreshHistoryStatus();
    emitChange();
    return true;
  },

  undo(): boolean {
    if (activeTransaction) {
      activeTransaction = null;
    }
    if (pastHistory.length === 0) return false;
    const entry = pastHistory[pastHistory.length - 1];
    pastHistory = pastHistory.slice(0, -1);
    const redoSnapshot = cloneScene3DStateForHistory(state);
    futureHistory = [
      ...futureHistory.slice(-(MAX_SCENE3D_HISTORY - 1)),
      { label: entry.label, state: redoSnapshot },
    ];
    refreshHistoryStatus();
    state = {
      ...cloneScene3DStateForHistory(entry.state),
      isPlaying: false,
      lastError: null,
      statusMessage: `元に戻しました: ${entry.label}`,
    };
    emitChange();
    return true;
  },

  redo(): boolean {
    if (activeTransaction) {
      activeTransaction = null;
    }
    if (futureHistory.length === 0) return false;
    const entry = futureHistory[futureHistory.length - 1];
    futureHistory = futureHistory.slice(0, -1);
    const undoSnapshot = cloneScene3DStateForHistory(state);
    pastHistory = [
      ...pastHistory.slice(-(MAX_SCENE3D_HISTORY - 1)),
      { label: entry.label, state: undoSnapshot },
    ];
    refreshHistoryStatus();
    state = {
      ...cloneScene3DStateForHistory(entry.state),
      isPlaying: false,
      lastError: null,
      statusMessage: `やり直しました: ${entry.label}`,
    };
    emitChange();
    return true;
  },

  focusSelectedObject(aspect = 16 / 9): boolean {
    const selected = state.objects.find((o) => o.id === state.selectedObjectId && o.visible);
    if (!selected) return false;
    const evaluated = evaluateScene3DAtTime(state);
    const targetRenderObj = evaluated.renderObjects.find((o) => o.id === selected.id && o.visible);
    if (!targetRenderObj) return false;
    const fitted = computeFitCameraForObjects([targetRenderObj], evaluated.camera, aspect);
    setStateWithHistory("視点フォーカス", (prev) => ({
      ...prev,
      camera: {
        ...prev.camera,
        target: fitted.target,
        distance: fitted.distance,
      },
      statusMessage: `${selected.name} へ視点をフォーカスしました`,
    }));
    return true;
  },

  jumpToPrevKeyframe(): number | null {
    const times = collectSortedScene3DKeyframeTimes(state);
    const prevTime = [...times].reverse().find((t) => t < state.currentTimeMs - 15) ?? null;
    if (prevTime === null) return null;
    setState((prev) => ({
      ...prev,
      isPlaying: false,
      currentTimeMs: prevTime,
      cameraMotion: {
        ...prev.cameraMotion,
        currentTimeSec: Number((prevTime / 1000).toFixed(4)),
      },
      statusMessage: `前のキーフレーム（${(prevTime / 1000).toFixed(2)}s）へ移動しました`,
    }));
    return prevTime;
  },

  jumpToNextKeyframe(): number | null {
    const times = collectSortedScene3DKeyframeTimes(state);
    const nextTime = times.find((t) => t > state.currentTimeMs + 15) ?? null;
    if (nextTime === null) return null;
    setState((prev) => ({
      ...prev,
      isPlaying: false,
      currentTimeMs: nextTime,
      cameraMotion: {
        ...prev.cameraMotion,
        currentTimeSec: Number((nextTime / 1000).toFixed(4)),
      },
      statusMessage: `次のキーフレーム（${(nextTime / 1000).toFixed(2)}s）へ移動しました`,
    }));
    return nextTime;
  },

  removeKeyframesAtCurrentTime(toleranceMs = 15): {
    removedObject: number;
    removedCamera: number;
  } {
    const t = state.currentTimeMs;
    const selectedObj = state.objects.find((o) => o.id === state.selectedObjectId) ?? null;
    const camMatch = state.cameraKeyframes.filter((kf) => Math.abs(kf.timeMs - t) <= toleranceMs);
    const objMatch = selectedObj
      ? selectedObj.keyframes.filter((kf) => Math.abs(kf.timeMs - t) <= toleranceMs)
      : [];
    if (camMatch.length === 0 && objMatch.length === 0) {
      return { removedObject: 0, removedCamera: 0 };
    }
    setStateWithHistory("現在時刻のキーフレーム削除", (prev) => ({
      ...prev,
      cameraKeyframes:
        camMatch.length > 0
          ? prev.cameraKeyframes.filter((kf) => Math.abs(kf.timeMs - t) > toleranceMs)
          : prev.cameraKeyframes,
      objects:
        objMatch.length > 0 && selectedObj
          ? prev.objects.map((obj) =>
              obj.id === selectedObj.id
                ? {
                    ...obj,
                    keyframes: obj.keyframes.filter((kf) => Math.abs(kf.timeMs - t) > toleranceMs),
                  }
                : obj,
            )
          : prev.objects,
      statusMessage: `${(t / 1000).toFixed(2)}s のキーフレームを削除しました`,
    }));
    return { removedObject: objMatch.length, removedCamera: camMatch.length };
  },

  clearError(): void {
    setState((prev) => ({ ...prev, lastError: null }));
  },

  selectObject(objectId: string | null): void {
    setState((prev) => ({ ...prev, selectedObjectId: objectId }));
  },

  addPrimitive(kind: Exclude<PrimitiveKind, "text3d">, customName?: string): Scene3DObject {
    const mesh = createPrimitiveMesh(kind);
    const id = allocateObjectId(kind);
    const offsetIndex = state.objects.length % 5;
    const xOffset = (offsetIndex - 2) * 0.45;
    const created: Scene3DObject = {
      id,
      name: customName?.trim() || `${mesh.name} ${nextObjectCounter - 1}`,
      kind: "primitive",
      primitiveKind: kind,
      visible: true,
      locked: false,
      mesh,
      transform: {
        position: { x: xOffset, y: kind === "plane" ? 0.02 : 0.75, z: 0 },
        rotationDeg: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      material: {
        ...DEFAULT_MATERIAL_3D,
        doubleSided: kind === "plane",
      },
      keyframes: [],
    };
    setStateWithHistory(`${created.name} を追加`, (prev) => ({
      ...prev,
      objects: [...prev.objects, created],
      selectedObjectId: created.id,
      lastError: null,
      statusMessage: `${created.name} を 3D 空間へ追加しました`,
    }));
    return created;
  },

  addText3D(text = "3D TITLE", options?: Partial<Text3DOptions>): Scene3DObject {
    const mergedOptions: Text3DOptions = {
      text: text.trim() || "3D TITLE",
      depth: clampNumber(options?.depth ?? 0.34, 0.05, 2.5),
      height: clampNumber(options?.height ?? 0.9, 0.25, 4.0),
      letterSpacing: clampNumber(options?.letterSpacing ?? 0.16, 0.05, 1.5),
    };
    const mesh = createExtrudedText3DMesh(mergedOptions);
    const id = allocateObjectId("text3d");
    const spawnPosition = resolveNonOverlappingText3DPosition(state.objects, mesh);
    const created: Scene3DObject = {
      id,
      name: `3D文字 (${mergedOptions.text})`,
      kind: "text3d",
      primitiveKind: "text3d",
      textOptions: mergedOptions,
      visible: true,
      locked: false,
      mesh,
      transform: {
        position: spawnPosition,
        rotationDeg: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      material: {
        ...DEFAULT_MATERIAL_3D,
        baseColorHex: "#f2c15a",
        metallic: 0.45,
        roughness: 0.26,
      },
      extrudeDepth: state.defaultTextExtrusion.extrudeDepth,
      sideShade: state.defaultTextExtrusion.sideShade,
      rimGlow: state.defaultTextExtrusion.rimGlow,
      keyframes: [],
    };
    setStateWithHistory(`3D文字「${mergedOptions.text}」を追加`, (prev) => ({
      ...prev,
      objects: [...prev.objects, created],
      selectedObjectId: created.id,
      lastError: null,
      statusMessage: `3D 立体文字「${mergedOptions.text}」を追加しました`,
    }));
    return created;
  },

  updateText3D(objectId: string, patch: Partial<Text3DOptions>): void {
    setState((prev) => ({
      ...prev,
      objects: prev.objects.map((obj) => {
        if (obj.id !== objectId || obj.kind !== "text3d" || obj.locked) {
          return obj;
        }
        const current = obj.textOptions ?? DEFAULT_TEXT3D_OPTIONS;
        const nextOptions: Text3DOptions = {
          text: patch.text !== undefined ? patch.text : current.text,
          depth: clampNumber(patch.depth ?? current.depth, 0.05, 2.5),
          height: clampNumber(patch.height ?? current.height, 0.25, 4.0),
          letterSpacing: clampNumber(patch.letterSpacing ?? current.letterSpacing, 0.05, 1.5),
        };
        const nextMesh = createExtrudedText3DMesh(nextOptions);
        return {
          ...obj,
          textOptions: nextOptions,
          mesh: nextMesh,
        };
      }),
    }));
  },

  importObjText(source: string, fileName = "model.obj"): Scene3DObject {
    try {
      const baseName = fileName.replace(/\.obj$/i, "") || "OBJ モデル";
      const parsed = parseObjMesh(source, baseName);
      const normalized = normalizeMeshToBounds(parsed, 2.2);
      const id = allocateObjectId("obj");
      const created: Scene3DObject = {
        id,
        name: normalized.name,
        kind: "imported_obj",
        sourceFileName: fileName,
        visible: true,
        locked: false,
        mesh: normalized,
        transform: {
          position: { x: 0, y: 1.0, z: 0 },
          rotationDeg: { x: 0, y: 0, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
        },
        material: {
          ...DEFAULT_MATERIAL_3D,
          baseColorHex: "#82b4f8",
          metallic: 0.22,
          roughness: 0.36,
        },
        keyframes: [],
      };
      setState((prev) => ({
        ...prev,
        objects: [...prev.objects, created],
        selectedObjectId: created.id,
        lastError: null,
        statusMessage: `OBJ 読み込み完了: ${created.name}（${created.mesh.triangles.length} 三角形）`,
      }));
      return created;
    } catch (error) {
      const message = error instanceof Error ? error.message : "OBJ 読み込みに失敗しました。";
      setState((prev) => ({ ...prev, lastError: message }));
      throw error;
    }
  },

  importGlbBytes(input: ArrayBuffer | Uint8Array, fileName = "model.glb"): Scene3DObject {
    try {
      const baseName = fileName.replace(/\.glb$/i, "") || "GLB モデル";
      const parsed = parseGlbMesh(input, baseName);
      const normalized = normalizeMeshToBounds(parsed, 2.2);
      const id = allocateObjectId("glb");
      const created: Scene3DObject = {
        id,
        name: normalized.name,
        kind: "imported_glb",
        sourceFileName: fileName,
        visible: true,
        locked: false,
        mesh: normalized,
        transform: {
          position: { x: 0, y: 1.0, z: 0 },
          rotationDeg: { x: 0, y: 0, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
        },
        material: {
          ...DEFAULT_MATERIAL_3D,
          baseColorHex: "#6ec99b",
          metallic: 0.3,
          roughness: 0.32,
        },
        keyframes: [],
      };
      setState((prev) => ({
        ...prev,
        objects: [...prev.objects, created],
        selectedObjectId: created.id,
        lastError: null,
        statusMessage: `GLB 読み込み完了: ${created.name}（${created.mesh.triangles.length} 三角形）`,
      }));
      return created;
    } catch (error) {
      const message = error instanceof Error ? error.message : "GLB 読み込みに失敗しました。";
      setState((prev) => ({ ...prev, lastError: message }));
      throw error;
    }
  },

  importGltfText(source: string, fileName = "model.gltf"): Scene3DObject {
    try {
      const baseName = fileName.replace(/\.gltf$/i, "") || "glTF モデル";
      const parsed = parseGltfMesh(source, baseName);
      const normalized = normalizeMeshToBounds(parsed, 2.2);
      const id = allocateObjectId("gltf");
      const created: Scene3DObject = {
        id,
        name: normalized.name,
        kind: "imported_gltf",
        sourceFileName: fileName,
        visible: true,
        locked: false,
        mesh: normalized,
        transform: {
          position: { x: 0, y: 1.0, z: 0 },
          rotationDeg: { x: 0, y: 0, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
        },
        material: {
          ...DEFAULT_MATERIAL_3D,
          baseColorHex: "#74c7b8",
          metallic: 0.28,
          roughness: 0.34,
        },
        keyframes: [],
      };
      setState((prev) => ({
        ...prev,
        objects: [...prev.objects, created],
        selectedObjectId: created.id,
        lastError: null,
        statusMessage: `glTF 読み込み完了: ${created.name}（${created.mesh.triangles.length} 三角形）`,
      }));
      return created;
    } catch (error) {
      const message = error instanceof Error ? error.message : "glTF 読み込みに失敗しました。";
      setState((prev) => ({ ...prev, lastError: message }));
      throw error;
    }
  },

  importStlBytes(input: ArrayBuffer | Uint8Array | string, fileName = "model.stl"): Scene3DObject {
    try {
      const baseName = fileName.replace(/\.stl$/i, "") || "STL モデル";
      const parsed = parseStlMesh(input, baseName);
      const normalized = normalizeMeshToBounds(parsed, 2.2);
      const id = allocateObjectId("stl");
      const created: Scene3DObject = {
        id,
        name: normalized.name,
        kind: "imported_stl",
        sourceFileName: fileName,
        visible: true,
        locked: false,
        mesh: normalized,
        transform: {
          position: { x: 0, y: 1.0, z: 0 },
          rotationDeg: { x: 0, y: 0, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
        },
        material: {
          ...DEFAULT_MATERIAL_3D,
          baseColorHex: "#9aa8f5",
          metallic: 0.25,
          roughness: 0.35,
        },
        keyframes: [],
      };
      setState((prev) => ({
        ...prev,
        objects: [...prev.objects, created],
        selectedObjectId: created.id,
        lastError: null,
        statusMessage: `STL 読み込み完了: ${created.name}（${created.mesh.triangles.length} 三角形）`,
      }));
      return created;
    } catch (error) {
      const message = error instanceof Error ? error.message : "STL 読み込みに失敗しました。";
      setState((prev) => ({ ...prev, lastError: message }));
      throw error;
    }
  },

  removeObject(objectId: string): void {
    const target = state.objects.find((o) => o.id === objectId);
    if (!target) return;
    if (target.locked) {
      setState((prev) => ({
        ...prev,
        statusMessage: `${target.name} はロック中のため削除できません`,
      }));
      return;
    }
    setStateWithHistory(`${target.name} を削除`, (prev) => {
      const remaining = prev.objects.filter((o) => o.id !== objectId);
      const nextSelected =
        prev.selectedObjectId === objectId
          ? (remaining[remaining.length - 1]?.id ?? null)
          : prev.selectedObjectId;
      return {
        ...prev,
        objects: remaining,
        selectedObjectId: nextSelected,
        statusMessage: `${target.name} を削除しました`,
      };
    });
  },

  duplicateObject(objectId: string): Scene3DObject | null {
    const source = state.objects.find((o) => o.id === objectId);
    if (!source) return null;
    const cloned: Scene3DObject = {
      ...source,
      id: allocateObjectId("copy"),
      name: `${source.name} コピー`,
      locked: false,
      transform: {
        position: {
          x: source.transform.position.x + 0.6,
          y: source.transform.position.y,
          z: source.transform.position.z,
        },
        rotationDeg: cloneVec3(source.transform.rotationDeg),
        scale: cloneVec3(source.transform.scale),
      },
      material: { ...source.material },
      textOptions: source.textOptions ? { ...source.textOptions } : undefined,
      keyframes: source.keyframes.map((kf) => ({
        ...kf,
        transform: cloneTransform3D(kf.transform),
      })),
    };
    setStateWithHistory(`${source.name} を複製`, (prev) => ({
      ...prev,
      objects: [...prev.objects, cloned],
      selectedObjectId: cloned.id,
      statusMessage: `${source.name} を複製しました`,
    }));
    return cloned;
  },

  toggleObjectVisibility(objectId: string): void {
    setState((prev) => ({
      ...prev,
      objects: prev.objects.map((o) => (o.id === objectId ? { ...o, visible: !o.visible } : o)),
    }));
  },

  toggleObjectLocked(objectId: string): void {
    setState((prev) => ({
      ...prev,
      objects: prev.objects.map((o) => (o.id === objectId ? { ...o, locked: !o.locked } : o)),
    }));
  },

  renameObject(objectId: string, name: string): void {
    setState((prev) => ({
      ...prev,
      objects: prev.objects.map((o) =>
        o.id === objectId && !o.locked ? { ...o, name: name.trim() || o.name } : o,
      ),
    }));
  },

  updateObjectTransform(
    objectId: string,
    patch: {
      position?: Partial<Transform3D["position"]>;
      rotationDeg?: Partial<Transform3D["rotationDeg"]>;
      scale?: Partial<Transform3D["scale"]>;
    },
  ): void {
    setStateWithHistory("立体物の変形", (prev) => {
      const target = prev.objects.find((obj) => obj.id === objectId);
      if (!target || target.locked) return prev;
      return {
        ...prev,
        objects: prev.objects.map((obj) => {
          if (obj.id !== objectId || obj.locked) return obj;
          return {
            ...obj,
            transform: {
              position: {
                x: patch.position?.x ?? obj.transform.position.x,
                y: patch.position?.y ?? obj.transform.position.y,
                z: patch.position?.z ?? obj.transform.position.z,
              },
              rotationDeg: {
                x: patch.rotationDeg?.x ?? obj.transform.rotationDeg.x,
                y: patch.rotationDeg?.y ?? obj.transform.rotationDeg.y,
                z: patch.rotationDeg?.z ?? obj.transform.rotationDeg.z,
              },
              scale: {
                x: clampNumber(patch.scale?.x ?? obj.transform.scale.x, 0.05, 20),
                y: clampNumber(patch.scale?.y ?? obj.transform.scale.y, 0.05, 20),
                z: clampNumber(patch.scale?.z ?? obj.transform.scale.z, 0.05, 20),
              },
            },
          };
        }),
      };
    });
  },

  resetObjectTransform(objectId: string): void {
    setStateWithHistory("変形リセット", (prev) => {
      const target = prev.objects.find((obj) => obj.id === objectId);
      if (!target || target.locked) return prev;
      return {
        ...prev,
        objects: prev.objects.map((obj) =>
          obj.id === objectId && !obj.locked
            ? { ...obj, transform: cloneTransform3D(DEFAULT_TRANSFORM_3D) }
            : obj,
        ),
      };
    });
  },

  updateObjectMaterial(objectId: string, patch: Partial<Material3D>): void {
    setStateWithHistory("質感の調整", (prev) => {
      const target = prev.objects.find((obj) => obj.id === objectId);
      if (!target || target.locked) return prev;
      return {
        ...prev,
        objects: prev.objects.map((obj) => {
          if (obj.id !== objectId || obj.locked) return obj;
          return {
            ...obj,
            material: {
              ...obj.material,
              ...patch,
              metallic: clampNumber(patch.metallic ?? obj.material.metallic, 0, 1),
              roughness: clampNumber(patch.roughness ?? obj.material.roughness, 0.04, 1),
              opacity: clampNumber(patch.opacity ?? obj.material.opacity, 0, 1),
              emissiveIntensity: clampNumber(
                patch.emissiveIntensity ?? obj.material.emissiveIntensity,
                0,
                5,
              ),
            },
          };
        }),
      };
    });
  },

  setObjectMaterialPreset(objectId: string, presetId: MaterialPreset3DId): void {
    const preset = getMaterialPreset3D(presetId);
    setStateWithHistory(`質感「${preset.label}」適用`, (prev) => {
      const target = prev.objects.find((obj) => obj.id === objectId);
      if (!target || target.locked) return prev;
      return {
        ...prev,
        objects: prev.objects.map((obj) => {
          if (obj.id !== objectId || obj.locked) return obj;
          return {
            ...obj,
            materialPreset: presetId,
            material: buildMaterialPatchForPreset(obj.material, presetId),
          };
        }),
        statusMessage: `質感を「${preset.label}」へ切り替えました`,
      };
    });
  },

  setLightingRig(rigId: StudioLightingRigId): void {
    const rig = getStudioLightingRig(rigId);
    setStateWithHistory(`照明「${rig.label}」切替`, (prev) => ({
      ...prev,
      lightingRigId: rig.id,
      useCustomLighting: false,
      lighting: studioLightingRigToLegacyLighting(rig),
      statusMessage: `スタジオ照明を「${rig.label}」へ切り替えました`,
    }));
  },

  setCameraMotionPreset(presetId: CameraMotionPresetId): void {
    setState((prev) => {
      const nextDurationSec = prev.cameraMotion.durationSec;
      const nextDurationMs =
        presetId === "static" ? prev.timelineDurationMs : Math.round(nextDurationSec * 1000);
      const nextTimeMs = Math.min(prev.currentTimeMs, nextDurationMs);
      return {
        ...prev,
        timelineDurationMs: nextDurationMs,
        currentTimeMs: nextTimeMs,
        cameraMotion: {
          ...prev.cameraMotion,
          presetId,
          currentTimeSec: Number((nextTimeMs / 1000).toFixed(4)),
        },
        statusMessage:
          presetId === "static"
            ? "カメラ軌道を固定モードへ戻しました"
            : `カメラ軌道を切り替えました (${nextDurationSec}秒)`,
      };
    });
  },

  setCameraMotionDurationSec(durationSec: number): void {
    const clampedSec = clampNumber(durationSec, 0.5, 120);
    const nextDurationMs = Math.round(clampedSec * 1000);
    setState((prev) => {
      const nextTimeMs = Math.min(prev.currentTimeMs, nextDurationMs);
      return {
        ...prev,
        timelineDurationMs: nextDurationMs,
        currentTimeMs: nextTimeMs,
        cameraMotion: {
          ...prev.cameraMotion,
          durationSec: clampedSec,
          currentTimeSec: Number((nextTimeMs / 1000).toFixed(4)),
        },
      };
    });
  },

  setCameraMotionEasing(easing: CameraMotionEasing): void {
    setState((prev) => ({
      ...prev,
      cameraMotion: {
        ...prev.cameraMotion,
        easing,
      },
    }));
  },

  setCameraMotionTimeSec(timeSec: number): void {
    setState((prev) => {
      const maxSec = Math.max(0.1, prev.timelineDurationMs / 1000);
      const clampedSec = clampNumber(timeSec, 0, maxSec);
      const nextTimeMs = Math.round(clampedSec * 1000);
      return {
        ...prev,
        currentTimeMs: nextTimeMs,
        cameraMotion: {
          ...prev.cameraMotion,
          currentTimeSec: Number((nextTimeMs / 1000).toFixed(4)),
        },
      };
    });
  },

  captureCameraMotionKeyframeA(): void {
    setState((prev) => ({
      ...prev,
      cameraMotion: {
        ...prev.cameraMotion,
        keyframeA: snapshotCameraPose(prev.camera),
      },
      statusMessage: `カメラ軌道 始点Aを記憶しました (水平 ${prev.camera.yawDeg.toFixed(0)}° / 距離 ${prev.camera.distance.toFixed(1)})`,
    }));
  },

  captureCameraMotionKeyframeB(): void {
    setState((prev) => ({
      ...prev,
      cameraMotion: {
        ...prev.cameraMotion,
        keyframeB: snapshotCameraPose(prev.camera),
      },
      statusMessage: `カメラ軌道 終点Bを記憶しました (水平 ${prev.camera.yawDeg.toFixed(0)}° / 距離 ${prev.camera.distance.toFixed(1)})`,
    }));
  },

  loadScene3DSnapshot(
    raw: Partial<Scene3DState> | Partial<PersistedScene3DSnapshot> | null | undefined,
  ): void {
    state = hydrateScene3DStateSnapshot(raw);
    clearHistory();
    emitChange();
  },

  orbitCamera(deltaYawDeg: number, deltaPitchDeg: number): void {
    setState((prev) => ({
      ...prev,
      camera: orbitCameraMath(prev.camera, deltaYawDeg, deltaPitchDeg),
    }));
  },

  panCamera(deltaRight: number, deltaUp: number): void {
    setState((prev) => ({
      ...prev,
      camera: panCameraMath(prev.camera, deltaRight, deltaUp),
    }));
  },

  zoomCamera(deltaFactor: number): void {
    setState((prev) => ({
      ...prev,
      camera: zoomCameraMath(prev.camera, deltaFactor),
    }));
  },

  updateCamera(
    patch: Partial<Omit<Camera3D, "target">> & { target?: Partial<Camera3D["target"]> },
  ): void {
    setState((prev) => ({
      ...prev,
      camera: {
        ...prev.camera,
        ...patch,
        target: {
          x: patch.target?.x ?? prev.camera.target.x,
          y: patch.target?.y ?? prev.camera.target.y,
          z: patch.target?.z ?? prev.camera.target.z,
        },
        distance: clampNumber(patch.distance ?? prev.camera.distance, 0.5, 100),
        pitchDeg: clampNumber(patch.pitchDeg ?? prev.camera.pitchDeg, -85, 85),
        fovDeg: clampNumber(patch.fovDeg ?? prev.camera.fovDeg, 15, 110),
      },
    }));
  },

  resetCamera(): void {
    setState((prev) => ({
      ...prev,
      camera: {
        ...DEFAULT_CAMERA_3D,
        target: cloneVec3(DEFAULT_CAMERA_3D.target),
      },
      statusMessage: "カメラ視点を初期位置へ戻しました",
    }));
  },

  applyCameraPreset(preset: Scene3DCameraPreset): void {
    const presets: Record<Scene3DCameraPreset, Partial<Camera3D>> = {
      perspective: { yawDeg: 32, pitchDeg: 20, distance: 6.2, fovDeg: 45 },
      front: { yawDeg: 0, pitchDeg: 4, distance: 5.8, fovDeg: 40 },
      top: { yawDeg: 0, pitchDeg: 82, distance: 7.2, fovDeg: 42 },
      side: { yawDeg: 90, pitchDeg: 10, distance: 6.0, fovDeg: 42 },
      hero: { yawDeg: -26, pitchDeg: -8, distance: 4.8, fovDeg: 35 },
    };
    const spec = presets[preset];
    setState((prev) => ({
      ...prev,
      camera: {
        ...prev.camera,
        ...spec,
        target: cloneVec3(prev.camera.target),
      },
    }));
  },

  updateAmbientLight(patch: Partial<AmbientLight3D>): void {
    setState((prev) => ({
      ...prev,
      useCustomLighting: true,
      lighting: {
        ...prev.lighting,
        ambient: {
          ...prev.lighting.ambient,
          ...patch,
          intensity: clampNumber(patch.intensity ?? prev.lighting.ambient.intensity, 0, 3),
        },
      },
    }));
  },

  updateDirectionalLight(
    patch: Partial<Omit<DirectionalLight3D, "direction">> & {
      direction?: Partial<DirectionalLight3D["direction"]>;
    },
  ): void {
    setState((prev) => ({
      ...prev,
      useCustomLighting: true,
      lighting: {
        ...prev.lighting,
        directional: {
          ...prev.lighting.directional,
          ...patch,
          direction: {
            x: patch.direction?.x ?? prev.lighting.directional.direction.x,
            y: patch.direction?.y ?? prev.lighting.directional.direction.y,
            z: patch.direction?.z ?? prev.lighting.directional.direction.z,
          },
          intensity: clampNumber(patch.intensity ?? prev.lighting.directional.intensity, 0, 5),
        },
      },
    }));
  },

  updatePointLight(
    patch: Partial<Omit<PointLight3D, "position">> & {
      position?: Partial<PointLight3D["position"]>;
    },
  ): void {
    setState((prev) => ({
      ...prev,
      useCustomLighting: true,
      lighting: {
        ...prev.lighting,
        point: {
          ...prev.lighting.point,
          ...patch,
          position: {
            x: patch.position?.x ?? prev.lighting.point.position.x,
            y: patch.position?.y ?? prev.lighting.point.position.y,
            z: patch.position?.z ?? prev.lighting.point.position.z,
          },
          intensity: clampNumber(patch.intensity ?? prev.lighting.point.intensity, 0, 8),
          range: clampNumber(patch.range ?? prev.lighting.point.range, 1, 60),
        },
      },
    }));
  },

  recordObjectKeyframe(
    objectId: string,
    easing: EasingKind = "ease_in_out",
    timeMs?: number,
  ): void {
    setStateWithHistory("オブジェクト KF 記録", (prev) => {
      const targetTime = clampNumber(
        timeMs ?? prev.currentTimeMs,
        0,
        Math.max(100, prev.timelineDurationMs),
      );
      return {
        ...prev,
        objects: prev.objects.map((obj) => {
          if (obj.id !== objectId) return obj;
          return {
            ...obj,
            keyframes: upsertObjectKeyframe(obj.keyframes, {
              timeMs: targetTime,
              transform: cloneTransform3D(obj.transform),
              easing,
            }),
          };
        }),
        statusMessage: `オブジェクトキーフレームを ${(targetTime / 1000).toFixed(2)}s へ打刻しました`,
      };
    });
  },

  removeObjectKeyframeAt(objectId: string, timeMs: number): void {
    setStateWithHistory("オブジェクト KF 削除", (prev) => {
      const target = prev.objects.find((obj) => obj.id === objectId);
      if (!target) return prev;
      const nextKfs = removeObjectKeyframe(target.keyframes, timeMs);
      if (nextKfs.length === target.keyframes.length) return prev;
      return {
        ...prev,
        objects: prev.objects.map((obj) =>
          obj.id === objectId ? { ...obj, keyframes: nextKfs } : obj,
        ),
        statusMessage: `${(timeMs / 1000).toFixed(2)}s のオブジェクトキーフレームを削除しました`,
      };
    });
  },

  recordCameraKeyframe(easing: EasingKind = "ease_in_out", timeMs?: number, hold = false): void {
    setStateWithHistory("カメラ KF 記録", (prev) => {
      const targetTime = clampNumber(
        timeMs ?? prev.currentTimeMs,
        0,
        Math.max(100, prev.timelineDurationMs),
      );
      return {
        ...prev,
        cameraKeyframes: upsertCameraKeyframe(prev.cameraKeyframes, {
          timeMs: targetTime,
          target: cloneVec3(prev.camera.target),
          distance: prev.camera.distance,
          yawDeg: prev.camera.yawDeg,
          pitchDeg: prev.camera.pitchDeg,
          fovDeg: prev.camera.fovDeg,
          easing,
          hold,
        }),
        statusMessage: `カメラキーフレームを ${(targetTime / 1000).toFixed(2)}s へ打刻しました`,
      };
    });
  },

  setCameraKeyframeHold(timeMs: number, hold: boolean): void {
    setState((prev) => ({
      ...prev,
      cameraKeyframes: prev.cameraKeyframes.map((kf) =>
        Math.abs(kf.timeMs - timeMs) <= 15 ? { ...kf, hold } : kf,
      ),
      statusMessage: hold
        ? `${(timeMs / 1000).toFixed(2)}s のカメラ切替を「瞬時カット（ホールド）」へ設定しました`
        : `${(timeMs / 1000).toFixed(2)}s のカメラ切替を「滑らか移動」へ戻しました`,
    }));
  },

  applyMultiAngleCutPreset(): void {
    setState((prev) => {
      const keyframes = buildThreeAngleCutKeyframes(prev.camera, prev.timelineDurationMs);
      return {
        ...prev,
        cameraKeyframes: keyframes,
        cameraMotion: {
          ...prev.cameraMotion,
          presetId: "static",
        },
        currentTimeMs: 0,
        statusMessage: "3アングル・カット割り（正面 → 斜めアップ → 俯瞰）を適用しました",
      };
    });
  },

  updateDof(patch: Partial<Scene3DDepthOfFieldConfig>): void {
    setState((prev) => ({
      ...prev,
      dof: normalizeScene3DDepthOfField({
        ...prev.dof,
        ...patch,
      }),
    }));
  },

  applyDofPreset(presetId: Scene3DDofPresetId): void {
    const preset = getScene3DDofPreset(presetId);
    setState((prev) => ({
      ...prev,
      dof: cloneScene3DDepthOfField(preset.config),
      statusMessage: `被写界深度プリセットを「${preset.label}」へ切り替えました`,
    }));
  },

  removeCameraKeyframeAt(timeMs: number): void {
    setStateWithHistory("カメラ KF 削除", (prev) => {
      const nextKfs = removeCameraKeyframe(prev.cameraKeyframes, timeMs);
      if (nextKfs.length === prev.cameraKeyframes.length) return prev;
      return {
        ...prev,
        cameraKeyframes: nextKfs,
        statusMessage: `${(timeMs / 1000).toFixed(2)}s のカメラキーフレームを削除しました`,
      };
    });
  },

  setCurrentTimeMs(timeMs: number): void {
    setState((prev) => {
      const nextTimeMs = clampNumber(Math.round(timeMs), 0, Math.max(100, prev.timelineDurationMs));
      return {
        ...prev,
        currentTimeMs: nextTimeMs,
        cameraMotion: {
          ...prev.cameraMotion,
          currentTimeSec: Number((nextTimeMs / 1000).toFixed(4)),
        },
      };
    });
  },

  setTimelineDurationMs(durationMs: number): void {
    setState((prev) => {
      const nextDuration = clampNumber(Math.round(durationMs), 500, 120000);
      const nextTimeMs = Math.min(prev.currentTimeMs, nextDuration);
      return {
        ...prev,
        timelineDurationMs: nextDuration,
        currentTimeMs: nextTimeMs,
        cameraMotion: {
          ...prev.cameraMotion,
          durationSec: Number((nextDuration / 1000).toFixed(3)),
          currentTimeSec: Number((nextTimeMs / 1000).toFixed(4)),
        },
      };
    });
  },

  setPlaying(isPlaying: boolean): void {
    setState((prev) => ({ ...prev, isPlaying }));
  },

  togglePlaying(): void {
    setState((prev) => ({ ...prev, isPlaying: !prev.isPlaying }));
  },

  setLoopPlayback(loopPlayback: boolean): void {
    setState((prev) => ({ ...prev, loopPlayback }));
  },

  setViewportFlags(patch: {
    showGrid?: boolean;
    showGizmo?: boolean;
    showWireframe?: boolean;
  }): void {
    setState((prev) => {
      const nextShowWireframe = patch.showWireframe ?? prev.showWireframe;
      const nextShadingMode: LookDevShadingMode =
        patch.showWireframe === undefined
          ? prev.shadingMode
          : patch.showWireframe
            ? "wireframe"
            : prev.shadingMode === "wireframe"
              ? "pbr"
              : prev.shadingMode;
      return {
        ...prev,
        showGrid: patch.showGrid ?? prev.showGrid,
        showGizmo: patch.showGizmo ?? prev.showGizmo,
        showWireframe: nextShowWireframe,
        shadingMode: nextShadingMode,
      };
    });
  },

  setShadingMode(mode: LookDevShadingMode): void {
    const spec = getLookDevShadingModeSpec(mode);
    setState((prev) => ({
      ...prev,
      shadingMode: mode,
      showWireframe: mode === "wireframe",
      statusMessage: `表示モードを「${spec.label}」へ切り替えました`,
    }));
  },

  setBackgroundMode(mode: Scene3DBackgroundMode, imageUrl?: string | null): void {
    setState((prev) => ({
      ...prev,
      backgroundMode: mode,
      backgroundImageUrl: imageUrl !== undefined ? imageUrl : prev.backgroundImageUrl,
      environment:
        mode === "transparent" || mode === "checker"
          ? { ...prev.environment, backdropId: "transparent" }
          : mode === "studio" && prev.environment.backdropId === "transparent"
            ? { ...prev.environment, backdropId: "studio_dark" }
            : prev.environment,
    }));
  },

  setEnvironmentBackdrop(backdropId: Scene3DBackdropPresetId): void {
    const preset = getScene3DBackdropPreset(backdropId);
    setState((prev) => ({
      ...prev,
      environment: {
        ...prev.environment,
        backdropId: preset.id,
      },
      backgroundMode: preset.id === "transparent" ? "checker" : "studio",
      statusMessage: `環境背景を「${preset.label}」へ切り替えました`,
    }));
  },

  setStudioEnvPreset(presetId: StudioEnvPresetId): void {
    const preset = getStudioEnvPreset(presetId);
    setState((prev) => ({
      ...prev,
      environment: normalizeScene3DEnvironment({
        ...prev.environment,
        environmentPreset: preset.id,
      }),
      statusMessage: `スタジオ環境映り込みを「${preset.label}」へ切り替えました`,
    }));
  },

  updateEnvironment(patch: Partial<Scene3DEnvironmentConfig>): void {
    setState((prev) => ({
      ...prev,
      environment: normalizeScene3DEnvironment({
        ...prev.environment,
        ...patch,
      }),
    }));
  },

  updateText3DExtrusion(objectId: string, patch: Partial<Text3DExtrusionStyle>): void {
    setState((prev) => ({
      ...prev,
      objects: prev.objects.map((obj) => {
        if (obj.id !== objectId || obj.kind !== "text3d" || obj.locked) {
          return obj;
        }
        const nextStyle = normalizeText3DExtrusionStyle({
          extrudeDepth: patch.extrudeDepth ?? obj.extrudeDepth,
          sideShade: patch.sideShade ?? obj.sideShade,
          rimGlow: patch.rimGlow ?? obj.rimGlow,
        });
        return {
          ...obj,
          extrudeDepth: nextStyle.extrudeDepth,
          sideShade: nextStyle.sideShade,
          rimGlow: nextStyle.rimGlow,
        };
      }),
    }));
  },

  updateDefaultText3DExtrusion(patch: Partial<Text3DExtrusionStyle>): void {
    setState((prev) => ({
      ...prev,
      defaultTextExtrusion: normalizeText3DExtrusionStyle({
        ...prev.defaultTextExtrusion,
        ...patch,
      }),
    }));
  },

  applyCameraBookmarkSnapshot(
    label: string,
    camera: Camera3D,
    dof: Scene3DDepthOfFieldConfig,
  ): void {
    const safeCamera: Camera3D = {
      target: cloneVec3(camera.target),
      distance: clampNumber(camera.distance, 0.5, 100),
      yawDeg: Number.isFinite(camera.yawDeg) ? camera.yawDeg : DEFAULT_CAMERA_3D.yawDeg,
      pitchDeg: clampNumber(camera.pitchDeg, -85, 85),
      fovDeg: clampNumber(camera.fovDeg, 15, 110),
      near: clampNumber(camera.near, 0.01, 50),
      far: clampNumber(camera.far, 10, 5000),
    };
    const safeDof = normalizeScene3DDepthOfField(dof);
    setStateWithHistory(`カメラ構図「${label}」切替`, (prev) => ({
      ...prev,
      camera: safeCamera,
      dof: safeDof,
      statusMessage: `カメラ構図「${label}」へ切り替えました`,
    }));
  },

  applyCustomLightingRigSnapshot(
    label: string,
    lightingRigId: StudioLightingRigId,
    useCustomLighting: boolean,
    lighting: LightingRig3D,
    environment: Scene3DEnvironmentConfig,
  ): void {
    const safeRigId: StudioLightingRigId = isStudioLightingRigId(lightingRigId)
      ? lightingRigId
      : "three_point";
    const safeLighting: LightingRig3D = {
      ambient: {
        colorHex: lighting.ambient.colorHex,
        intensity: clampNumber(lighting.ambient.intensity, 0, 3),
      },
      directional: {
        enabled: Boolean(lighting.directional.enabled),
        direction: cloneVec3(lighting.directional.direction),
        colorHex: lighting.directional.colorHex,
        intensity: clampNumber(lighting.directional.intensity, 0, 5),
      },
      point: {
        enabled: Boolean(lighting.point.enabled),
        position: cloneVec3(lighting.point.position),
        colorHex: lighting.point.colorHex,
        intensity: clampNumber(lighting.point.intensity, 0, 5),
        range: clampNumber(lighting.point.range, 0.5, 100),
      },
    };
    const safeEnvironment = normalizeScene3DEnvironment(environment);
    setStateWithHistory(`照明リグ「${label}」適用`, (prev) => ({
      ...prev,
      lightingRigId: safeRigId,
      useCustomLighting: Boolean(useCustomLighting),
      lighting: safeLighting,
      environment: safeEnvironment,
      statusMessage: `照明リグ「${label}」を適用しました`,
    }));
  },
};
