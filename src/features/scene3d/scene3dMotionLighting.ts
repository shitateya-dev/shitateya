/**
 * Fusion 3D スタジオ照明リグ・オブジェクト質感プリセット・カメラ軌道アニメーションの純粋計算エンジン。
 * UI・DOM・I/O へ依存せず、すべての照明シェーディングと時刻ベースのカメラ軌道を決定論的に評価する。
 */

import {
  evaluateStudioRimAndFillRgb,
  getStudioEnvPreset,
  type StudioEnvPresetId,
  sampleStudioEnvironmentIrradianceRgb,
  sampleStudioEnvironmentRgb,
} from "./scene3dEnvironment";
import {
  addVec3,
  type Camera3D,
  clampNumber,
  cloneVec3,
  dotVec3,
  hexToRgb,
  type LightingRig3D,
  lengthVec3,
  lerpNumber,
  lerpVec3,
  type Material3D,
  normalizeVec3,
  type ShadedColorResult,
  subVec3,
  type Vec3,
} from "./scene3dMath";

export type StudioLightingRigId =
  "three_point" | "neon_cyber" | "golden_sunset" | "high_key_white" | "noir_rim";

export type MaterialPreset3DId =
  "matte" | "glossy" | "metallic_gold" | "metallic_silver" | "neon_emissive" | "glass_clear";

export type CameraMotionPresetId =
  "static" | "turntable_360" | "dolly_in" | "cinematic_orbit" | "custom_ab";

export type CameraMotionEasing = "linear" | "easeInOut" | "easeOutCubic";

export interface StudioDirectionalLightSpec {
  readonly direction: Vec3;
  readonly colorHex: string;
  readonly rgbMultiplier: readonly [number, number, number];
  readonly intensity: number;
}

export interface StudioLightingRig {
  readonly id: StudioLightingRigId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly keyLight: StudioDirectionalLightSpec;
  readonly fillLight: StudioDirectionalLightSpec;
  readonly rimLight: StudioDirectionalLightSpec;
  readonly ambientColorHex: string;
  readonly ambientRgbMultiplier: readonly [number, number, number];
  readonly ambientIntensity: number;
  readonly specularStrength: number;
  readonly backdropTopHex: string;
  readonly backdropBottomHex: string;
}

export interface MaterialPreset3D {
  readonly id: MaterialPreset3DId;
  readonly label: string;
  readonly description: string;
  readonly baseTintHex: string | null;
  readonly tintBlend: number;
  readonly metallic: number;
  readonly roughness: number;
  readonly diffuseStrength: number;
  readonly specularStrength: number;
  readonly shininess: number;
  readonly emissiveHex: string;
  readonly emissiveIntensity: number;
  readonly rimGlowIntensity: number;
  readonly opacity: number;
}

export interface CameraMotionPresetSpec {
  readonly id: CameraMotionPresetId;
  readonly label: string;
  readonly description: string;
}

export interface CameraPoseSnapshot {
  target: Vec3;
  distance: number;
  yawDeg: number;
  pitchDeg: number;
  fovDeg: number;
}

export interface CameraMotionConfig {
  presetId: CameraMotionPresetId;
  durationSec: number;
  easing: CameraMotionEasing;
  keyframeA: CameraPoseSnapshot | null;
  keyframeB: CameraPoseSnapshot | null;
  currentTimeSec: number;
}

export const CAMERA_MOTION_DURATION_OPTIONS: readonly number[] = [2, 4, 8];

export const STUDIO_LIGHTING_RIGS: readonly StudioLightingRig[] = [
  {
    id: "three_point",
    label: "3点スタジオ照明",
    shortLabel: "3点照明",
    description: "温かみのあるキー光＋寒色フィル光＋輪郭を引き立てるリム光の標準スタジオ構成",
    keyLight: {
      direction: { x: 0.65, y: 0.85, z: 0.72 },
      colorHex: "#fff4e4",
      rgbMultiplier: [1.0, 0.96, 0.9],
      intensity: 1.15,
    },
    fillLight: {
      direction: { x: -0.75, y: 0.35, z: 0.55 },
      colorHex: "#a8c8ff",
      rgbMultiplier: [0.72, 0.84, 1.0],
      intensity: 0.48,
    },
    rimLight: {
      direction: { x: -0.35, y: 0.65, z: -0.85 },
      colorHex: "#e2efff",
      rgbMultiplier: [0.92, 0.96, 1.0],
      intensity: 0.62,
    },
    ambientColorHex: "#b8c6e0",
    ambientRgbMultiplier: [0.76, 0.8, 0.88],
    ambientIntensity: 0.3,
    specularStrength: 1.0,
    backdropTopHex: "#1a1d24",
    backdropBottomHex: "#111318",
  },
  {
    id: "neon_cyber",
    label: "ネオン・サイバー",
    shortLabel: "ネオン",
    description: "シアン主光とマゼンタ逆光リムに深い暗室環境光を合わせた近未来ライティング",
    keyLight: {
      direction: { x: 0.75, y: 0.45, z: 0.65 },
      colorHex: "#22e5ff",
      rgbMultiplier: [0.18, 0.92, 1.0],
      intensity: 1.35,
    },
    fillLight: {
      direction: { x: -0.65, y: -0.2, z: 0.65 },
      colorHex: "#4b34d6",
      rgbMultiplier: [0.38, 0.25, 0.95],
      intensity: 0.45,
    },
    rimLight: {
      direction: { x: -0.55, y: 0.55, z: -0.85 },
      colorHex: "#ff2bd6",
      rgbMultiplier: [1.0, 0.2, 0.84],
      intensity: 1.35,
    },
    ambientColorHex: "#181230",
    ambientRgbMultiplier: [0.14, 0.12, 0.26],
    ambientIntensity: 0.18,
    specularStrength: 1.35,
    backdropTopHex: "#110c20",
    backdropBottomHex: "#090a14",
  },
  {
    id: "golden_sunset",
    label: "夕暮れドラマチック",
    shortLabel: "夕暮れ",
    description: "低い琥珀色の斜光と紫のフィル光で立体感を強調するシネマティック照明",
    keyLight: {
      direction: { x: 0.92, y: 0.22, z: 0.48 },
      colorHex: "#ff9c3b",
      rgbMultiplier: [1.0, 0.64, 0.26],
      intensity: 1.4,
    },
    fillLight: {
      direction: { x: -0.72, y: 0.42, z: 0.52 },
      colorHex: "#7c56b8",
      rgbMultiplier: [0.54, 0.38, 0.78],
      intensity: 0.46,
    },
    rimLight: {
      direction: { x: -0.45, y: 0.32, z: -0.85 },
      colorHex: "#ffd089",
      rgbMultiplier: [1.0, 0.82, 0.54],
      intensity: 0.85,
    },
    ambientColorHex: "#4a3552",
    ambientRgbMultiplier: [0.38, 0.28, 0.42],
    ambientIntensity: 0.26,
    specularStrength: 1.15,
    backdropTopHex: "#241822",
    backdropBottomHex: "#120e16",
  },
  {
    id: "high_key_white",
    label: "ハイキー白スタジオ",
    shortLabel: "白スタジオ",
    description: "商品撮影向けの明るく柔らかな全面ライティングで影を抑えてクリーンに見せる",
    keyLight: {
      direction: { x: 0.48, y: 0.92, z: 0.75 },
      colorHex: "#ffffff",
      rgbMultiplier: [1.0, 1.0, 1.0],
      intensity: 1.25,
    },
    fillLight: {
      direction: { x: -0.78, y: 0.55, z: 0.62 },
      colorHex: "#f2f6ff",
      rgbMultiplier: [0.95, 0.97, 1.0],
      intensity: 0.85,
    },
    rimLight: {
      direction: { x: 0.0, y: 0.78, z: -0.78 },
      colorHex: "#ffffff",
      rgbMultiplier: [1.0, 1.0, 1.0],
      intensity: 0.65,
    },
    ambientColorHex: "#eef3fc",
    ambientRgbMultiplier: [0.94, 0.96, 1.0],
    ambientIntensity: 0.58,
    specularStrength: 0.9,
    backdropTopHex: "#303540",
    backdropBottomHex: "#22262e",
  },
  {
    id: "noir_rim",
    label: "暗室リムライト",
    shortLabel: "暗室リム",
    description: "深い暗闇の中で輪郭だけ鋭く浮かび上がらせる高コントラストな逆光演出",
    keyLight: {
      direction: { x: 0.55, y: 0.72, z: 0.42 },
      colorHex: "#cfd8e8",
      rgbMultiplier: [0.82, 0.86, 0.92],
      intensity: 0.36,
    },
    fillLight: {
      direction: { x: -0.65, y: 0.15, z: 0.5 },
      colorHex: "#303a4f",
      rgbMultiplier: [0.22, 0.26, 0.36],
      intensity: 0.08,
    },
    rimLight: {
      direction: { x: -0.25, y: 0.58, z: -0.92 },
      colorHex: "#e8f2ff",
      rgbMultiplier: [0.95, 0.98, 1.0],
      intensity: 1.55,
    },
    ambientColorHex: "#161a24",
    ambientRgbMultiplier: [0.1, 0.12, 0.16],
    ambientIntensity: 0.08,
    specularStrength: 1.45,
    backdropTopHex: "#0b0c10",
    backdropBottomHex: "#060709",
  },
];

export const MATERIAL_PRESETS_3D: readonly MaterialPreset3D[] = [
  {
    id: "matte",
    label: "マット",
    description: "反射を抑えた落ち着いた拡散質感",
    baseTintHex: null,
    tintBlend: 0,
    metallic: 0.02,
    roughness: 0.92,
    diffuseStrength: 1.05,
    specularStrength: 0.08,
    shininess: 8,
    emissiveHex: "#000000",
    emissiveIntensity: 0,
    rimGlowIntensity: 0,
    opacity: 1,
  },
  {
    id: "glossy",
    label: "グロス",
    description: "鋭く明るい鏡面ハイライトを持つ光沢仕上げ",
    baseTintHex: null,
    tintBlend: 0,
    metallic: 0.12,
    roughness: 0.14,
    diffuseStrength: 0.92,
    specularStrength: 1.25,
    shininess: 96,
    emissiveHex: "#000000",
    emissiveIntensity: 0,
    rimGlowIntensity: 0.1,
    opacity: 1,
  },
  {
    id: "metallic_gold",
    label: "金属・金",
    description: "温かみのあるゴールド反射と強い金属光沢",
    baseTintHex: "#f4c542",
    tintBlend: 0.85,
    metallic: 0.92,
    roughness: 0.22,
    diffuseStrength: 0.55,
    specularStrength: 1.45,
    shininess: 64,
    emissiveHex: "#3a2504",
    emissiveIntensity: 0.08,
    rimGlowIntensity: 0.18,
    opacity: 1,
  },
  {
    id: "metallic_silver",
    label: "金属・銀",
    description: "クールなクロームシルバーとシャープなハイライト",
    baseTintHex: "#dce6f2",
    tintBlend: 0.82,
    metallic: 0.94,
    roughness: 0.16,
    diffuseStrength: 0.52,
    specularStrength: 1.55,
    shininess: 88,
    emissiveHex: "#141c28",
    emissiveIntensity: 0.06,
    rimGlowIntensity: 0.22,
    opacity: 1,
  },
  {
    id: "neon_emissive",
    label: "ネオン発光",
    description: "暗所でも鮮やかに自己発光し輪郭が光るネオン質感",
    baseTintHex: "#30e8ff",
    tintBlend: 0.68,
    metallic: 0.15,
    roughness: 0.28,
    diffuseStrength: 0.65,
    specularStrength: 0.95,
    shininess: 48,
    emissiveHex: "#24f0ff",
    emissiveIntensity: 0.82,
    rimGlowIntensity: 0.72,
    opacity: 1,
  },
  {
    id: "glass_clear",
    label: "ガラス",
    description: "半透明クリアボディと鋭いスペキュラ縁反射",
    baseTintHex: "#cfeaff",
    tintBlend: 0.7,
    metallic: 0.08,
    roughness: 0.08,
    diffuseStrength: 0.42,
    specularStrength: 1.65,
    shininess: 128,
    emissiveHex: "#244868",
    emissiveIntensity: 0.1,
    rimGlowIntensity: 0.55,
    opacity: 0.42,
  },
];

export const CAMERA_MOTION_PRESETS: readonly CameraMotionPresetSpec[] = [
  {
    id: "static",
    label: "固定",
    description: "カメラ位置を固定します",
  },
  {
    id: "turntable_360",
    label: "360°回転",
    description: "被写体の周囲を 360° ターンテーブル回転します",
  },
  {
    id: "dolly_in",
    label: "ドリーイン",
    description: "被写体へ滑らかに接近しながらわずかに仰角を調整します",
  },
  {
    id: "cinematic_orbit",
    label: "シネマ回り込み",
    description: "水平回り込み・仰角アーク・緩やかなズームを組み合わせた軌道",
  },
  {
    id: "custom_ab",
    label: "A→B 軌道",
    description: "記憶した 2 つのカメラ視点 A から B へ指定イージングで移動します",
  },
];

const RIG_MAP = new Map<StudioLightingRigId, StudioLightingRig>(
  STUDIO_LIGHTING_RIGS.map((rig) => [rig.id, rig]),
);

const MATERIAL_PRESET_MAP = new Map<MaterialPreset3DId, MaterialPreset3D>(
  MATERIAL_PRESETS_3D.map((preset) => [preset.id, preset]),
);

export function isStudioLightingRigId(value: unknown): value is StudioLightingRigId {
  return typeof value === "string" && RIG_MAP.has(value as StudioLightingRigId);
}

export function isMaterialPreset3DId(value: unknown): value is MaterialPreset3DId {
  return typeof value === "string" && MATERIAL_PRESET_MAP.has(value as MaterialPreset3DId);
}

export function isCameraMotionPresetId(value: unknown): value is CameraMotionPresetId {
  return (
    value === "static" ||
    value === "turntable_360" ||
    value === "dolly_in" ||
    value === "cinematic_orbit" ||
    value === "custom_ab"
  );
}

export function isCameraMotionEasing(value: unknown): value is CameraMotionEasing {
  return value === "linear" || value === "easeInOut" || value === "easeOutCubic";
}

export function getStudioLightingRig(rigId: StudioLightingRigId): StudioLightingRig {
  return RIG_MAP.get(rigId) ?? STUDIO_LIGHTING_RIGS[0];
}

export function getMaterialPreset3D(presetId: MaterialPreset3DId): MaterialPreset3D {
  return MATERIAL_PRESET_MAP.get(presetId) ?? MATERIAL_PRESETS_3D[0];
}

export function createDefaultCameraMotionConfig(): CameraMotionConfig {
  return {
    presetId: "static",
    durationSec: 4,
    easing: "easeInOut",
    keyframeA: null,
    keyframeB: null,
    currentTimeSec: 0,
  };
}

export function snapshotCameraPose(camera: Camera3D): CameraPoseSnapshot {
  return {
    target: cloneVec3(camera.target),
    distance: clampNumber(camera.distance, 0.5, 100),
    yawDeg: camera.yawDeg,
    pitchDeg: clampNumber(camera.pitchDeg, -85, 85),
    fovDeg: clampNumber(camera.fovDeg, 15, 110),
  };
}

export function cloneCameraPoseSnapshot(
  pose: CameraPoseSnapshot | null,
): CameraPoseSnapshot | null {
  if (!pose) return null;
  return {
    target: cloneVec3(pose.target),
    distance: clampNumber(pose.distance, 0.5, 100),
    yawDeg: Number.isFinite(pose.yawDeg) ? pose.yawDeg : 0,
    pitchDeg: clampNumber(pose.pitchDeg, -85, 85),
    fovDeg: clampNumber(pose.fovDeg, 15, 110),
  };
}

export function cloneCameraMotionConfig(config: CameraMotionConfig): CameraMotionConfig {
  return {
    presetId: config.presetId,
    durationSec: clampNumber(config.durationSec, 0.5, 120),
    easing: config.easing,
    keyframeA: cloneCameraPoseSnapshot(config.keyframeA),
    keyframeB: cloneCameraPoseSnapshot(config.keyframeB),
    currentTimeSec: clampNumber(config.currentTimeSec, 0, Math.max(0.5, config.durationSec)),
  };
}

/**
 * スタジオ照明リグを既存の `LightingRig3D` 構造へ同期する（インスペクタ表示・書き出し互換用）。
 */
export function studioLightingRigToLegacyLighting(rig: StudioLightingRig): LightingRig3D {
  return {
    ambient: {
      colorHex: rig.ambientColorHex,
      intensity: rig.ambientIntensity,
    },
    directional: {
      enabled: true,
      direction: cloneVec3(rig.keyLight.direction),
      colorHex: rig.keyLight.colorHex,
      intensity: rig.keyLight.intensity,
    },
    point: {
      enabled: true,
      position: {
        x: rig.rimLight.direction.x * 5,
        y: Math.max(1.2, rig.rimLight.direction.y * 4.5),
        z: rig.rimLight.direction.z * 5,
      },
      colorHex: rig.rimLight.colorHex,
      intensity: rig.rimLight.intensity,
      range: 16,
    },
  };
}

/**
 * 質感プリセット適用時の `Material3D` 更新パッチを生成する。
 */
export function buildMaterialPatchForPreset(
  current: Material3D,
  presetId: MaterialPreset3DId,
): Material3D {
  const preset = getMaterialPreset3D(presetId);
  return {
    ...current,
    baseColorHex: preset.baseTintHex ?? current.baseColorHex,
    metallic: preset.metallic,
    roughness: preset.roughness,
    opacity: preset.opacity,
    emissiveHex: preset.emissiveHex,
    emissiveIntensity: preset.emissiveIntensity,
  };
}

export function applyCameraMotionEasing(t: number, easing: CameraMotionEasing): number {
  const u = clampNumber(t, 0, 1);
  if (easing === "easeInOut") {
    return u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2;
  }
  if (easing === "easeOutCubic") {
    return 1 - (1 - u) ** 3;
  }
  return u;
}

/**
 * 指定時刻 `timeSec` におけるカメラ軌道アニメーションの姿勢を決定論的に評価する。
 */
export function evaluateCameraMotionAtTime(
  baseCamera: Camera3D,
  motion: CameraMotionConfig,
  timeSec: number,
): Camera3D {
  const durationSec = Math.max(0.1, Number.isFinite(motion.durationSec) ? motion.durationSec : 4);
  const clampedSec = clampNumber(timeSec, 0, durationSec);
  const u = clampedSec / durationSec;
  const eased = applyCameraMotionEasing(u, motion.easing);

  if (motion.presetId === "static") {
    return {
      ...baseCamera,
      target: cloneVec3(baseCamera.target),
    };
  }

  if (motion.presetId === "turntable_360") {
    // ターンテーブルは一定角速度で 0° → 360° へシームレスに周回する
    return {
      ...baseCamera,
      target: cloneVec3(baseCamera.target),
      yawDeg: Number((baseCamera.yawDeg + u * 360).toFixed(4)),
    };
  }

  if (motion.presetId === "dolly_in") {
    const endDistance = Math.max(1.2, baseCamera.distance * 0.52);
    const nextDistance = lerpNumber(baseCamera.distance, endDistance, eased);
    const nextPitch = clampNumber(baseCamera.pitchDeg - 6 * eased, -85, 85);
    const nextFov = clampNumber(baseCamera.fovDeg - 4 * eased, 15, 110);
    return {
      ...baseCamera,
      target: cloneVec3(baseCamera.target),
      distance: Number(nextDistance.toFixed(4)),
      pitchDeg: Number(nextPitch.toFixed(4)),
      fovDeg: Number(nextFov.toFixed(4)),
    };
  }

  if (motion.presetId === "cinematic_orbit") {
    const nextYaw = baseCamera.yawDeg + 80 * eased;
    const elevationArc = Math.sin(u * Math.PI) * 14 - 4 * eased;
    const nextPitch = clampNumber(baseCamera.pitchDeg + elevationArc, -85, 85);
    const nextDistance = clampNumber(baseCamera.distance * (1 - 0.24 * eased), 0.5, 100);
    const nextFov = clampNumber(baseCamera.fovDeg - 3 * eased, 15, 110);
    return {
      ...baseCamera,
      target: cloneVec3(baseCamera.target),
      yawDeg: Number(nextYaw.toFixed(4)),
      pitchDeg: Number(nextPitch.toFixed(4)),
      distance: Number(nextDistance.toFixed(4)),
      fovDeg: Number(nextFov.toFixed(4)),
    };
  }

  // custom_ab: ユーザー記憶の Keyframe A → Keyframe B を指定イージングで補間する
  const poseA = motion.keyframeA;
  const poseB = motion.keyframeB;
  if (!poseA || !poseB) {
    return {
      ...baseCamera,
      target: cloneVec3(baseCamera.target),
    };
  }

  return {
    ...baseCamera,
    target: lerpVec3(poseA.target, poseB.target, eased),
    distance: Number(
      clampNumber(lerpNumber(poseA.distance, poseB.distance, eased), 0.5, 100).toFixed(4),
    ),
    yawDeg: Number(lerpNumber(poseA.yawDeg, poseB.yawDeg, eased).toFixed(4)),
    pitchDeg: Number(
      clampNumber(lerpNumber(poseA.pitchDeg, poseB.pitchDeg, eased), -85, 85).toFixed(4),
    ),
    fovDeg: Number(clampNumber(lerpNumber(poseA.fovDeg, poseB.fovDeg, eased), 15, 110).toFixed(4)),
  };
}

/**
 * 3光源（Key / Fill / Rim）スタジオ照明リグ + 質感プリセット対応 Blinn-Phong シェーディング計算。
 */
export function shadeSurfaceWithStudioRig(params: {
  normal: Vec3;
  worldPos: Vec3;
  cameraPos: Vec3;
  material: Material3D;
  materialPreset?: MaterialPreset3D | null;
  studioRig?: StudioLightingRig | null;
  fallbackLighting?: LightingRig3D;
  environmentPreset?: StudioEnvPresetId;
  environmentIntensity?: number;
  rimLightIntensity?: number;
}): ShadedColorResult {
  const {
    normal,
    worldPos,
    cameraPos,
    material,
    materialPreset,
    studioRig,
    fallbackLighting,
    environmentPreset = "none",
    environmentIntensity = 0.85,
    rimLightIntensity = 0,
  } = params;

  const n = normalizeVec3(normal);
  const viewDir = normalizeVec3(subVec3(cameraPos, worldPos));
  const ndotv = clampNumber(Math.abs(dotVec3(n, viewDir)), 0, 1);

  const rawBase = hexToRgb(material.baseColorHex);
  let baseR = rawBase.r / 255;
  let baseG = rawBase.g / 255;
  let baseB = rawBase.b / 255;

  if (materialPreset?.baseTintHex && materialPreset.tintBlend > 0) {
    const tint = hexToRgb(materialPreset.baseTintHex);
    const blend = clampNumber(materialPreset.tintBlend, 0, 1);
    baseR = lerpNumber(baseR, tint.r / 255, blend);
    baseG = lerpNumber(baseG, tint.g / 255, blend);
    baseB = lerpNumber(baseB, tint.b / 255, blend);
  }

  const metallic = clampNumber(materialPreset ? materialPreset.metallic : material.metallic, 0, 1);
  const roughness = clampNumber(
    materialPreset ? materialPreset.roughness : material.roughness,
    0.04,
    1,
  );
  const diffuseFactor = materialPreset ? materialPreset.diffuseStrength : 1 - metallic * 0.65;
  const shininess = materialPreset ? materialPreset.shininess : lerpNumber(112, 6, roughness);
  const matSpecStrength = materialPreset
    ? materialPreset.specularStrength
    : lerpNumber(0.95, 0.08, roughness) * lerpNumber(0.45, 1.15, metallic);

  const specTintR = lerpNumber(1, baseR, metallic);
  const specTintG = lerpNumber(1, baseG, metallic);
  const specTintB = lerpNumber(1, baseB, metallic);

  let outR = 0;
  let outG = 0;
  let outB = 0;

  if (studioRig) {
    const ambI = clampNumber(studioRig.ambientIntensity, 0, 4);
    outR += baseR * studioRig.ambientRgbMultiplier[0] * ambI;
    outG += baseG * studioRig.ambientRgbMultiplier[1] * ambI;
    outB += baseB * studioRig.ambientRgbMultiplier[2] * ambI;

    const rigSpec = clampNumber(studioRig.specularStrength, 0, 3);
    const lights: ReadonlyArray<{ spec: StudioDirectionalLightSpec; isRim: boolean }> = [
      { spec: studioRig.keyLight, isRim: false },
      { spec: studioRig.fillLight, isRim: false },
      { spec: studioRig.rimLight, isRim: true },
    ];

    for (const { spec: light, isRim } of lights) {
      if (light.intensity <= 0) continue;
      const lightDir = normalizeVec3(light.direction);
      const ndotl = Math.max(0, dotVec3(n, lightDir));
      const lR = light.rgbMultiplier[0] * light.intensity;
      const lG = light.rgbMultiplier[1] * light.intensity;
      const lB = light.rgbMultiplier[2] * light.intensity;

      outR += baseR * diffuseFactor * ndotl * lR;
      outG += baseG * diffuseFactor * ndotl * lG;
      outB += baseB * diffuseFactor * ndotl * lB;

      if (ndotl > 0) {
        const halfVec = normalizeVec3(addVec3(lightDir, viewDir));
        const specTerm = Math.max(0, dotVec3(n, halfVec)) ** shininess * matSpecStrength * rigSpec;
        outR += specTintR * specTerm * lR;
        outG += specTintG * specTerm * lG;
        outB += specTintB * specTerm * lB;
      }

      if (isRim) {
        const fresnel = (1 - ndotv) ** 2.2;
        const rimAlign = Math.max(0.18, dotVec3(n, lightDir) * 0.55 + 0.45);
        const rimBoost = fresnel * rimAlign * 0.52;
        outR += lR * rimBoost;
        outG += lG * rimBoost;
        outB += lB * rimBoost;
      }
    }
  } else if (fallbackLighting) {
    const ambRgb = hexToRgb(fallbackLighting.ambient.colorHex);
    const ambI = clampNumber(fallbackLighting.ambient.intensity, 0, 4);
    outR += baseR * (ambRgb.r / 255) * ambI;
    outG += baseG * (ambRgb.g / 255) * ambI;
    outB += baseB * (ambRgb.b / 255) * ambI;

    if (fallbackLighting.directional.enabled && fallbackLighting.directional.intensity > 0) {
      const dirRgb = hexToRgb(fallbackLighting.directional.colorHex);
      const lightDir = normalizeVec3(fallbackLighting.directional.direction);
      const ndotl = Math.max(0, dotVec3(n, lightDir));
      const intensity = clampNumber(fallbackLighting.directional.intensity, 0, 8);
      const lR = (dirRgb.r / 255) * intensity;
      const lG = (dirRgb.g / 255) * intensity;
      const lB = (dirRgb.b / 255) * intensity;

      outR += baseR * diffuseFactor * ndotl * lR;
      outG += baseG * diffuseFactor * ndotl * lG;
      outB += baseB * diffuseFactor * ndotl * lB;

      if (ndotl > 0) {
        const halfVec = normalizeVec3(addVec3(lightDir, viewDir));
        const specTerm = Math.max(0, dotVec3(n, halfVec)) ** shininess * matSpecStrength;
        outR += specTintR * specTerm * lR;
        outG += specTintG * specTerm * lG;
        outB += specTintB * specTerm * lB;
      }
    }

    if (fallbackLighting.point.enabled && fallbackLighting.point.intensity > 0) {
      const toLight = subVec3(fallbackLighting.point.position, worldPos);
      const dist = lengthVec3(toLight);
      const range = Math.max(0.5, fallbackLighting.point.range);
      if (dist < range) {
        const lightDir = normalizeVec3(toLight);
        const ndotl = Math.max(0, dotVec3(n, lightDir));
        const falloff = (1 - dist / range) ** 2;
        const intensity = clampNumber(fallbackLighting.point.intensity, 0, 12) * falloff;
        const pRgb = hexToRgb(fallbackLighting.point.colorHex);
        const lR = (pRgb.r / 255) * intensity;
        const lG = (pRgb.g / 255) * intensity;
        const lB = (pRgb.b / 255) * intensity;

        outR += baseR * diffuseFactor * ndotl * lR;
        outG += baseG * diffuseFactor * ndotl * lG;
        outB += baseB * diffuseFactor * ndotl * lB;

        if (ndotl > 0) {
          const halfVec = normalizeVec3(addVec3(lightDir, viewDir));
          const specTerm = Math.max(0, dotVec3(n, halfVec)) ** shininess * matSpecStrength;
          outR += specTintR * specTerm * lR;
          outG += specTintG * specTerm * lG;
          outB += specTintB * specTerm * lB;
        }
      }
    }
  }

  // スタジオ HDRI 環境映り込み（Schlick Fresnel + 拡散環境光ラップ + 3点リム／フィル光）
  const envPreset: StudioEnvPresetId = environmentPreset;
  const envIntensity = clampNumber(environmentIntensity, 0, 2);
  const effectiveRim =
    rimLightIntensity > 0
      ? clampNumber(rimLightIntensity, 0, 2)
      : getStudioEnvPreset(envPreset).defaultRimIntensity;

  if ((envPreset !== "none" && envIntensity > 0) || effectiveRim > 0) {
    if (envPreset !== "none" && envIntensity > 0) {
      const ndvSigned = dotVec3(n, viewDir);
      const reflectDir: Vec3 = {
        x: n.x * 2 * ndvSigned - viewDir.x,
        y: n.y * 2 * ndvSigned - viewDir.y,
        z: n.z * 2 * ndvSigned - viewDir.z,
      };
      const envSpec = sampleStudioEnvironmentRgb(envPreset, reflectDir, roughness);
      const om = clampNumber(1 - ndotv, 0, 1);
      const om5 = om * om * om * om * om;
      const f0R = lerpNumber(0.04, baseR, metallic);
      const f0G = lerpNumber(0.04, baseG, metallic);
      const f0B = lerpNumber(0.04, baseB, metallic);
      const invR = 1 - roughness;
      const frR = f0R + (Math.max(invR, f0R) - f0R) * om5;
      const frG = f0G + (Math.max(invR, f0G) - f0G) * om5;
      const frB = f0B + (Math.max(invR, f0B) - f0B) * om5;

      outR += envSpec[0] * frR * envIntensity * 0.72;
      outG += envSpec[1] * frG * envIntensity * 0.72;
      outB += envSpec[2] * frB * envIntensity * 0.72;

      const envDiff = sampleStudioEnvironmentIrradianceRgb(envPreset, n);
      const diffScale = (1 - metallic) * 0.24 * envIntensity;
      outR += baseR * envDiff[0] * diffScale;
      outG += baseG * envDiff[1] * diffScale;
      outB += baseB * envDiff[2] * diffScale;

      if (materialPreset?.id === "glass_clear" || material.opacity < 0.88) {
        const glassFresnel = 0.04 + 0.96 * om5;
        const glassScale = glassFresnel * 0.65 * envIntensity * (1 - roughness * 0.45);
        outR += envSpec[0] * glassScale;
        outG += envSpec[1] * glassScale;
        outB += envSpec[2] * glassScale;
      }
    }

    if (effectiveRim > 0) {
      const rimFill = evaluateStudioRimAndFillRgb(envPreset, n, ndotv, effectiveRim);
      outR += rimFill[0] * 0.55;
      outG += rimFill[1] * 0.55;
      outB += rimFill[2] * 0.55;
    }
  }

  // Emissive + プリセット固有リムグロー（ネオン発光・ガラス縁反射など）
  const presetEmissive = materialPreset ? materialPreset.emissiveIntensity : 0;
  const emissiveIntensity = clampNumber(Math.max(material.emissiveIntensity, presetEmissive), 0, 5);
  if (emissiveIntensity > 0) {
    const emHex =
      materialPreset && presetEmissive >= material.emissiveIntensity && presetEmissive > 0
        ? materialPreset.emissiveHex
        : material.emissiveHex;
    const emRgb = hexToRgb(emHex);
    outR += (emRgb.r / 255) * emissiveIntensity;
    outG += (emRgb.g / 255) * emissiveIntensity;
    outB += (emRgb.b / 255) * emissiveIntensity;
  }

  if (materialPreset && materialPreset.rimGlowIntensity > 0) {
    const fresnelGlow = (1 - ndotv) ** 1.8 * materialPreset.rimGlowIntensity;
    const glowHex =
      materialPreset.emissiveIntensity > 0.15
        ? materialPreset.emissiveHex
        : (materialPreset.baseTintHex ?? material.baseColorHex);
    const glowRgb = hexToRgb(glowHex);
    outR += (glowRgb.r / 255) * fresnelGlow;
    outG += (glowRgb.g / 255) * fresnelGlow;
    outB += (glowRgb.b / 255) * fresnelGlow;
  }

  const r = Math.round(clampNumber(outR, 0, 1) * 255);
  const g = Math.round(clampNumber(outG, 0, 1) * 255);
  const b = Math.round(clampNumber(outB, 0, 1) * 255);
  const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

  return { r, g, b, luminance };
}
