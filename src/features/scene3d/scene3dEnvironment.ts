/**
 * 3D スタジオ環境背景・床接地影・床映り込み・3D 立体文字押し出し装飾の純粋ドメイン計算＆描画モジュール。
 * ライブビューポートと PNG 書き出し／Photo・タイムライン送出の双方で完全に同一の描画計算を共有する。
 */

import {
  clampNumber,
  computeMeshBounds,
  dotVec3,
  hexToRgb,
  lerpNumber,
  type Mat4,
  mat4FromTransform,
  mat4ProjectPoint,
  mat4TransformPoint,
  normalizeVec3,
  rgbToCss,
  type Vec3,
} from "./scene3dMath";
import type { StudioLightingRig } from "./scene3dMotionLighting";

export type StudioEnvPresetId =
  "none" | "studio_softbox" | "warm_sunset" | "cyber_neon" | "natural_daylight";

export interface StudioEnvPresetSpec {
  readonly id: StudioEnvPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly swatchStyle: string;
  readonly defaultRimIntensity: number;
}

export const STUDIO_ENV_PRESETS: readonly StudioEnvPresetSpec[] = [
  {
    id: "none",
    label: "なし",
    shortLabel: "なし",
    description: "環境映り込みを使わず、基本照明のみで描画します",
    swatchStyle: "linear-gradient(135deg, #272b33 0%, #15181e 100%)",
    defaultRimIntensity: 0,
  },
  {
    id: "studio_softbox",
    label: "スタジオソフトボックス",
    shortLabel: "ソフトボックス",
    description: "天井と左右の大型ソフトボックスによる商品撮影向けスタジオ映り込み",
    swatchStyle: "linear-gradient(135deg, #f2f5fa 0%, #98a8c2 52%, #1d222c 100%)",
    defaultRimIntensity: 0.42,
  },
  {
    id: "warm_sunset",
    label: "暖色サンセット",
    shortLabel: "サンセット",
    description: "黄金色の夕日と藍色の黄昏空が金属・ガラスへ暖かく映り込む夕景環境",
    swatchStyle: "linear-gradient(135deg, #201c48 0%, #a04458 44%, #ff9d3b 100%)",
    defaultRimIntensity: 0.58,
  },
  {
    id: "cyber_neon",
    label: "ネオン夜景",
    shortLabel: "ネオン夜景",
    description: "シアンとマゼンタのデュアルネオン管が艶やかに反射する暗室スタジオ",
    swatchStyle: "linear-gradient(135deg, #00e8ff 0%, #1d1246 50%, #ff2bd6 100%)",
    defaultRimIntensity: 0.72,
  },
  {
    id: "natural_daylight",
    label: "自然光デイライト",
    shortLabel: "自然光",
    description: "澄んだ青空ドームと柔らかな太陽光による自然な屋外映り込み",
    swatchStyle: "linear-gradient(180deg, #3c88e8 0%, #c8e2ff 55%, #88847a 100%)",
    defaultRimIntensity: 0.34,
  },
];

const STUDIO_ENV_PRESET_MAP = new Map<StudioEnvPresetId, StudioEnvPresetSpec>(
  STUDIO_ENV_PRESETS.map((preset) => [preset.id, preset]),
);

export function isStudioEnvPresetId(value: unknown): value is StudioEnvPresetId {
  return typeof value === "string" && STUDIO_ENV_PRESET_MAP.has(value as StudioEnvPresetId);
}

export function getStudioEnvPreset(id: StudioEnvPresetId): StudioEnvPresetSpec {
  return STUDIO_ENV_PRESET_MAP.get(id) ?? STUDIO_ENV_PRESETS[0];
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = Math.max(1e-5, edge1 - edge0);
  const t = clampNumber((x - edge0) / denom, 0, 1);
  return t * t * (3 - 2 * t);
}

function analyticalPanel(dir: Vec3, panelDir: Vec3, halfCos: number, softness: number): number {
  const d = dotVec3(dir, panelDir);
  return smoothstep(halfCos - softness, halfCos + softness * 0.35, d);
}

/**
 * Rust `scene3d::domain::sample_studio_environment` と同一数式の解析的 HDRI 環境映り込みサンプラー。
 */
export function sampleStudioEnvironmentRgb(
  preset: StudioEnvPresetId,
  dir: Vec3,
  roughness: number,
): [number, number, number] {
  if (preset === "none") return [0, 0, 0];

  const d = normalizeVec3(dir);
  const r = clampNumber(roughness, 0.04, 1);
  const panelSoft = 0.08 + r * 0.46;
  const panelEnergy = 1 / (1 + r * 1.9);
  const y = clampNumber(d.y, -1, 1);

  if (preset === "studio_softbox") {
    const skyT = smoothstep(-0.15, 0.75, y);
    const floorT = smoothstep(-0.65, 0, y);
    let er = y >= 0 ? lerpNumber(0.16, 0.28, skyT) : lerpNumber(0.05, 0.16, floorT);
    let eg = y >= 0 ? lerpNumber(0.18, 0.31, skyT) : lerpNumber(0.055, 0.18, floorT);
    let eb = y >= 0 ? lerpNumber(0.22, 0.36, skyT) : lerpNumber(0.07, 0.22, floorT);

    const topP = analyticalPanel(d, { x: 0.07, y: 0.93, z: 0.36 }, 0.7, panelSoft) * panelEnergy;
    const leftP = analyticalPanel(d, { x: -0.78, y: 0.31, z: 0.54 }, 0.76, panelSoft) * panelEnergy;
    const rightP = analyticalPanel(d, { x: 0.81, y: 0.24, z: 0.53 }, 0.78, panelSoft) * panelEnergy;
    const rimP = analyticalPanel(d, { x: -0.22, y: 0.5, z: -0.84 }, 0.8, panelSoft) * panelEnergy;

    er += 2.25 * topP + 1.7 * leftP + 1.28 * rightP + 1.1 * rimP;
    eg += 2.3 * topP + 1.62 * leftP + 1.44 * rightP + 1.18 * rimP;
    eb += 2.38 * topP + 1.5 * leftP + 1.68 * rightP + 1.32 * rimP;
    return [er, eg, eb];
  }

  if (preset === "warm_sunset") {
    const bandDenom = 0.28 + r * 0.18;
    const horizonBand = Math.exp(-(((y - 0.08) / bandDenom) ** 2));
    const upT = smoothstep(0.14, 0.82, y);
    const downT = smoothstep(-0.65, 0, y);
    let er = y >= 0 ? lerpNumber(0.72, 0.14, upT) : lerpNumber(0.24, 0.518, downT);
    let eg = y >= 0 ? lerpNumber(0.3, 0.09, upT) : lerpNumber(0.11, 0.216, downT);
    let eb = y >= 0 ? lerpNumber(0.12, 0.22, upT) : lerpNumber(0.04, 0.086, downT);

    const hScale = horizonBand * (0.72 + 0.28 * Math.max(0, d.x));
    er += 2.15 * hScale;
    eg += 0.9 * hScale;
    eb += 0.18 * hScale;

    const sunP = analyticalPanel(d, { x: 0.68, y: 0.24, z: 0.69 }, 0.78, panelSoft) * panelEnergy;
    const glowP =
      analyticalPanel(d, { x: 0.28, y: 0.34, z: 0.9 }, 0.48, panelSoft + 0.14) * panelEnergy * 0.7;
    const duskP = analyticalPanel(d, { x: -0.78, y: 0.36, z: 0.51 }, 0.66, panelSoft) * panelEnergy;

    er += 3.45 * sunP + 1.65 * glowP + 0.62 * duskP;
    eg += 1.5 * sunP + 0.74 * glowP + 0.26 * duskP;
    eb += 0.26 * sunP + 0.16 * glowP + 0.34 * duskP;
    return [er, eg, eb];
  }

  if (preset === "cyber_neon") {
    const baseT = smoothstep(-0.4, 0.5, y);
    let er = lerpNumber(0.018, 0.025, baseT);
    let eg = lerpNumber(0.022, 0.025, baseT);
    let eb = lerpNumber(0.055, 0.085, baseT);

    const bandDenom = 0.24 + r * 0.18;
    const horizonBand = Math.exp(-(((y - 0.02) / bandDenom) ** 2));
    const leftW = smoothstep(-0.85, 0.15, -d.x) * horizonBand * 0.55;
    const rightW = smoothstep(-0.85, 0.15, d.x) * horizonBand * 0.55;
    er += 0.08 * leftW + 1.15 * rightW;
    eg += 0.82 * leftW + 0.12 * rightW;
    eb += 1.15 * leftW + 0.88 * rightW;

    const cyanP = analyticalPanel(d, { x: -0.74, y: 0.24, z: 0.63 }, 0.74, panelSoft) * panelEnergy;
    const magP = analyticalPanel(d, { x: 0.74, y: 0.22, z: 0.64 }, 0.74, panelSoft) * panelEnergy;
    const uvP = analyticalPanel(d, { x: 0, y: 0.88, z: 0.47 }, 0.72, panelSoft) * panelEnergy;
    const frontP =
      analyticalPanel(d, { x: 0.32, y: 0.12, z: 0.94 }, 0.78, panelSoft) * panelEnergy * 0.7;

    er += 0.08 * cyanP + 2.95 * magP + 0.68 * uvP + 2.15 * frontP;
    eg += 2.45 * cyanP + 0.16 * magP + 0.24 * uvP + 0.18 * frontP;
    eb += 3.05 * cyanP + 2.35 * magP + 1.85 * uvP + 1.95 * frontP;
    return [er, eg, eb];
  }

  // natural_daylight
  const upT = smoothstep(0.04, 0.78, y);
  const downT = smoothstep(-0.55, 0, y);
  let er = y >= 0 ? lerpNumber(0.92, 0.24, upT) : lerpNumber(0.36, 0.754, downT);
  let eg = y >= 0 ? lerpNumber(1.0, 0.58, upT) : lerpNumber(0.35, 0.82, downT);
  let eb = y >= 0 ? lerpNumber(1.12, 1.32, upT) : lerpNumber(0.31, 0.918, downT);

  const sunP = analyticalPanel(d, { x: 0.46, y: 0.72, z: 0.52 }, 0.82, panelSoft) * panelEnergy;
  const skyP =
    analyticalPanel(d, { x: -0.48, y: 0.66, z: 0.58 }, 0.62, panelSoft) * panelEnergy * 0.75;

  er += 2.65 * sunP + 0.55 * skyP;
  eg += 2.48 * sunP + 0.85 * skyP;
  eb += 2.08 * sunP + 1.35 * skyP;
  return [er, eg, eb];
}

export function sampleStudioEnvironmentIrradianceRgb(
  preset: StudioEnvPresetId,
  normal: Vec3,
): [number, number, number] {
  if (preset === "none") return [0, 0, 0];
  const yT = clampNumber(normal.y * 0.5 + 0.5, 0, 1);
  const xT = clampNumber(normal.x * 0.5 + 0.5, 0, 1);

  if (preset === "studio_softbox") {
    return [lerpNumber(0.14, 0.68, yT), lerpNumber(0.15, 0.71, yT), lerpNumber(0.18, 0.76, yT)];
  }
  if (preset === "warm_sunset") {
    const sR = lerpNumber(0.24, 0.88, xT);
    const sG = lerpNumber(0.18, 0.44, xT);
    const sB = lerpNumber(0.36, 0.18, xT);
    const w = 0.35 + 0.65 * yT;
    return [lerpNumber(0.22, sR, w), lerpNumber(0.12, sG, w), lerpNumber(0.08, sB, w)];
  }
  if (preset === "cyber_neon") {
    const w = 0.45 + 0.55 * yT;
    return [
      lerpNumber(0.08, 0.82, xT) * w,
      lerpNumber(0.66, 0.14, xT) * w,
      lerpNumber(0.85, 0.72, xT) * w,
    ];
  }
  return [lerpNumber(0.38, 0.54, yT), lerpNumber(0.37, 0.76, yT), lerpNumber(0.33, 1.08, yT)];
}

export function evaluateStudioRimAndFillRgb(
  preset: StudioEnvPresetId,
  normal: Vec3,
  ndotv: number,
  rimIntensity: number,
): [number, number, number] {
  if (rimIntensity <= 0) return [0, 0, 0];
  const om = clampNumber(1 - ndotv, 0, 1);
  const fresnelRim = om * om * om;

  let rimDir: Vec3 = { x: -0.34, y: 0.58, z: -0.74 };
  let rimCol: [number, number, number] = [0.95, 0.98, 1.05];
  let fillDir: Vec3 = { x: 0.75, y: 0.25, z: 0.61 };
  let fillCol: [number, number, number] = [0.18, 0.21, 0.26];

  if (preset === "warm_sunset") {
    rimDir = { x: -0.42, y: 0.45, z: -0.79 };
    rimCol = [1.35, 0.72, 0.3];
    fillDir = { x: -0.72, y: 0.3, z: 0.62 };
    fillCol = [0.16, 0.12, 0.26];
  } else if (preset === "cyber_neon") {
    rimDir = { x: 0.48, y: 0.42, z: -0.77 };
    rimCol = [1.35, 0.22, 1.18];
    fillDir = { x: -0.76, y: 0.25, z: 0.6 };
    fillCol = [0.08, 0.38, 0.48];
  } else if (preset === "natural_daylight") {
    rimDir = { x: -0.3, y: 0.68, z: -0.67 };
    rimCol = [0.9, 1.02, 1.18];
    fillDir = { x: -0.68, y: 0.36, z: 0.64 };
    fillCol = [0.18, 0.24, 0.32];
  }

  const rimAlign = clampNumber(dotVec3(normal, rimDir) * 0.5 + 0.5, 0.15, 1);
  const rimScale = fresnelRim * rimAlign * rimIntensity * 0.85;
  const fillScale = Math.max(0, dotVec3(normal, fillDir)) * rimIntensity * 0.28;

  return [
    rimCol[0] * rimScale + fillCol[0] * fillScale,
    rimCol[1] * rimScale + fillCol[1] * fillScale,
    rimCol[2] * rimScale + fillCol[2] * fillScale,
  ];
}

export type Scene3DBackdropPresetId =
  "studio_dark" | "cyclorama_white" | "cyber_neon" | "sunset_sky" | "product_stage" | "transparent";

export type Scene3DRenderTarget = "viewport" | "export";

export interface Scene3DBackdropPreset {
  readonly id: Scene3DBackdropPresetId;
  readonly label: string;
  readonly description: string;
  readonly isLight: boolean;
  readonly swatchStyle: string;
  readonly topHex: string;
  readonly bottomHex: string;
}

export interface Scene3DEnvironmentConfig {
  backdropId: Scene3DBackdropPresetId;
  environmentPreset: StudioEnvPresetId;
  environmentIntensity: number;
  rimLightIntensity: number;
  contactShadowEnabled: boolean;
  shadowOpacity: number;
  shadowBlur: number;
  floorReflection: number;
}

export interface Text3DExtrusionStyle {
  extrudeDepth: number;
  sideShade: number;
  rimGlow: number;
}

export interface Scene3DFloorObjectInput {
  id: string;
  visible: boolean;
  mesh: {
    vertices: readonly Vec3[];
    triangles: ReadonlyArray<readonly [number, number, number]>;
  };
  transform: {
    position: Vec3;
    rotationDeg: Vec3;
    scale: Vec3;
  };
  material: {
    baseColorHex: string;
    opacity: number;
  };
}

export interface Scene3DBackdropAndFloorResult {
  backdropDrawn: boolean;
  transparentExport: boolean;
  pedestalDrawn: boolean;
  contactShadowCount: number;
  reflectionTriangleCount: number;
}

export interface Text3DExtrusionTriangleInput {
  points: readonly [
    readonly [number, number],
    readonly [number, number],
    readonly [number, number],
  ];
  depth: number;
  opacity: number;
  shadedRgb: { r: number; g: number; b: number };
  isFrontCap?: boolean;
}

export interface Render3DTextExtrusionParams {
  triangles: readonly Text3DExtrusionTriangleInput[];
  extrudeDepth: number;
  sideShade: number;
  rimGlow: number;
  /** オブジェクトのローカル -Z 方向をスクリーン空間へ投影した 1 層あたり移動量 (px) */
  stepScreenX: number;
  stepScreenY: number;
  rimColorHex: string;
  phase?: "back_layers" | "rim_glow" | "all";
}

export interface Render3DTextExtrusionResult {
  layerPasses: number;
  trianglesDrawn: number;
  rimGlowDrawn: boolean;
}

export const SCENE3D_ENVIRONMENT_BACKDROPS: readonly Scene3DBackdropPreset[] = [
  {
    id: "studio_dark",
    label: "スタジオ暗幕",
    description: "放射状スポットライトと繊細な周辺減光を備えた定番の暗幕スタジオ背景",
    isLight: false,
    swatchStyle: "radial-gradient(circle at 50% 34%, #3d4860 0%, #171a22 55%, #090b10 100%)",
    topHex: "#1c202a",
    bottomHex: "#0a0c10",
  },
  {
    id: "cyclorama_white",
    label: "白ホリゾント",
    description: "商品撮影スタジオのような清潔で明るい白ホリゾントのグラデーション背景",
    isLight: true,
    swatchStyle: "linear-gradient(180deg, #f5f7fb 0%, #ffffff 52%, #d2d9e6 100%)",
    topHex: "#f4f6fa",
    bottomHex: "#cfd6e3",
  },
  {
    id: "cyber_neon",
    label: "サイバーネオン",
    description: "深い藍色空間にシアンとマゼンタの地平線リム発光が映える近未来スタジオ",
    isLight: false,
    swatchStyle: "linear-gradient(135deg, #09081b 0%, #1c1242 46%, #00c8e8 74%, #e62bc4 100%)",
    topHex: "#070614",
    bottomHex: "#090818",
  },
  {
    id: "sunset_sky",
    label: "夕暮れスカイ",
    description: "黄昏の紫から琥珀色の地平線へ溶け込むシネマティックな夕景グラデーション",
    isLight: false,
    swatchStyle: "linear-gradient(180deg, #1b1736 0%, #6f335c 45%, #ef8b42 74%, #1d131d 100%)",
    topHex: "#1a1736",
    bottomHex: "#161019",
  },
  {
    id: "product_stage",
    label: "プロダクト展示台",
    description: "円形ターンテーブル展示台と真上からのリムスポットを備えた商品演出ステージ",
    isLight: false,
    swatchStyle: "radial-gradient(circle at 50% 62%, #475d82 0%, #1f2634 45%, #0d1016 100%)",
    topHex: "#141820",
    bottomHex: "#0d1016",
  },
  {
    id: "transparent",
    label: "透過合成用",
    description: "プレビューでは透過チェック柄を表示し、書き出し・送出時は完全透過PNGを保持",
    isLight: false,
    swatchStyle: "repeating-conic-gradient(#3b414d 0% 25%, #232730 0% 50%) 50% / 8px 8px",
    topHex: "#1c1e22",
    bottomHex: "#252930",
  },
];

export const DEFAULT_SCENE3D_ENVIRONMENT: Scene3DEnvironmentConfig = {
  backdropId: "studio_dark",
  environmentPreset: "none",
  environmentIntensity: 0.85,
  rimLightIntensity: 0,
  contactShadowEnabled: true,
  shadowOpacity: 0.48,
  shadowBlur: 0.55,
  floorReflection: 0.28,
};

export const DEFAULT_TEXT3D_EXTRUSION_STYLE: Text3DExtrusionStyle = {
  extrudeDepth: 8,
  sideShade: 0.52,
  rimGlow: 0.25,
};

const BACKDROP_MAP = new Map<Scene3DBackdropPresetId, Scene3DBackdropPreset>(
  SCENE3D_ENVIRONMENT_BACKDROPS.map((preset) => [preset.id, preset]),
);

export function isScene3DBackdropPresetId(value: unknown): value is Scene3DBackdropPresetId {
  return typeof value === "string" && BACKDROP_MAP.has(value as Scene3DBackdropPresetId);
}

export function getScene3DBackdropPreset(id: Scene3DBackdropPresetId): Scene3DBackdropPreset {
  return BACKDROP_MAP.get(id) ?? SCENE3D_ENVIRONMENT_BACKDROPS[0];
}

export function createDefaultScene3DEnvironment(): Scene3DEnvironmentConfig {
  return { ...DEFAULT_SCENE3D_ENVIRONMENT };
}

export function cloneScene3DEnvironment(env: Scene3DEnvironmentConfig): Scene3DEnvironmentConfig {
  return {
    backdropId: isScene3DBackdropPresetId(env.backdropId) ? env.backdropId : "studio_dark",
    environmentPreset: isStudioEnvPresetId(env.environmentPreset) ? env.environmentPreset : "none",
    environmentIntensity: clampNumber(env.environmentIntensity ?? 0.85, 0, 2),
    rimLightIntensity: clampNumber(env.rimLightIntensity ?? 0, 0, 2),
    contactShadowEnabled: Boolean(env.contactShadowEnabled),
    shadowOpacity: clampNumber(env.shadowOpacity, 0, 1),
    shadowBlur: clampNumber(env.shadowBlur, 0, 1),
    floorReflection: clampNumber(env.floorReflection, 0, 0.85),
  };
}

export function normalizeScene3DEnvironment(
  raw?: Partial<Scene3DEnvironmentConfig> | null,
): Scene3DEnvironmentConfig {
  if (!raw || typeof raw !== "object") {
    return createDefaultScene3DEnvironment();
  }
  return {
    backdropId: isScene3DBackdropPresetId(raw.backdropId)
      ? raw.backdropId
      : DEFAULT_SCENE3D_ENVIRONMENT.backdropId,
    environmentPreset: isStudioEnvPresetId(raw.environmentPreset)
      ? raw.environmentPreset
      : DEFAULT_SCENE3D_ENVIRONMENT.environmentPreset,
    environmentIntensity: clampNumber(
      typeof raw.environmentIntensity === "number"
        ? raw.environmentIntensity
        : DEFAULT_SCENE3D_ENVIRONMENT.environmentIntensity,
      0,
      2,
    ),
    rimLightIntensity: clampNumber(
      typeof raw.rimLightIntensity === "number"
        ? raw.rimLightIntensity
        : DEFAULT_SCENE3D_ENVIRONMENT.rimLightIntensity,
      0,
      2,
    ),
    contactShadowEnabled:
      typeof raw.contactShadowEnabled === "boolean"
        ? raw.contactShadowEnabled
        : DEFAULT_SCENE3D_ENVIRONMENT.contactShadowEnabled,
    shadowOpacity: clampNumber(
      typeof raw.shadowOpacity === "number"
        ? raw.shadowOpacity
        : DEFAULT_SCENE3D_ENVIRONMENT.shadowOpacity,
      0,
      1,
    ),
    shadowBlur: clampNumber(
      typeof raw.shadowBlur === "number" ? raw.shadowBlur : DEFAULT_SCENE3D_ENVIRONMENT.shadowBlur,
      0,
      1,
    ),
    floorReflection: clampNumber(
      typeof raw.floorReflection === "number"
        ? raw.floorReflection
        : DEFAULT_SCENE3D_ENVIRONMENT.floorReflection,
      0,
      0.85,
    ),
  };
}

export function createDefaultText3DExtrusionStyle(): Text3DExtrusionStyle {
  return { ...DEFAULT_TEXT3D_EXTRUSION_STYLE };
}

export function normalizeText3DExtrusionStyle(
  raw?: Partial<Text3DExtrusionStyle> | null,
): Text3DExtrusionStyle {
  if (!raw || typeof raw !== "object") {
    return createDefaultText3DExtrusionStyle();
  }
  return {
    extrudeDepth: Math.round(
      clampNumber(
        typeof raw.extrudeDepth === "number"
          ? raw.extrudeDepth
          : DEFAULT_TEXT3D_EXTRUSION_STYLE.extrudeDepth,
        0,
        24,
      ),
    ),
    sideShade: clampNumber(
      typeof raw.sideShade === "number" ? raw.sideShade : DEFAULT_TEXT3D_EXTRUSION_STYLE.sideShade,
      0,
      1,
    ),
    rimGlow: clampNumber(
      typeof raw.rimGlow === "number" ? raw.rimGlow : DEFAULT_TEXT3D_EXTRUSION_STYLE.rimGlow,
      0,
      1,
    ),
  };
}

function projectPoint(
  viewProj: Mat4,
  point: Vec3,
  width: number,
  height: number,
): { x: number; y: number; depth: number; visible: boolean } {
  const projected = mat4ProjectPoint(viewProj, point);
  if (!projected.visible) {
    return { x: 0, y: 0, depth: projected.ndcZ, visible: false };
  }
  return {
    x: (projected.ndcX * 0.5 + 0.5) * width,
    y: (0.5 - projected.ndcY * 0.5) * height,
    depth: projected.clipW,
    visible: true,
  };
}

function drawCheckerPattern(ctx: CanvasRenderingContext2D, width: number, height: number): void {
  const tile = 16;
  ctx.fillStyle = "#1c1e22";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#252930";
  for (let y = 0; y < height; y += tile) {
    const rowOffset = (Math.floor(y / tile) % 2) * tile;
    for (let x = rowOffset; x < width; x += tile * 2) {
      ctx.fillRect(x, y, tile, tile);
    }
  }
}

function drawRadialGlow(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  stops: ReadonlyArray<readonly [number, string]>,
  width: number,
  height: number,
): void {
  if (typeof ctx.createRadialGradient !== "function") return;
  const grad = ctx.createRadialGradient(cx, cy, Math.max(0, rInner), cx, cy, Math.max(1, rOuter));
  for (const [offset, color] of stops) {
    grad.addColorStop(offset, color);
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);
}

function drawStudioBackdropPreset(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  backdropId: Scene3DBackdropPresetId,
  studioRig?: StudioLightingRig | null,
): void {
  const maxDim = Math.max(width, height);
  const hasLinear = typeof ctx.createLinearGradient === "function";

  if (backdropId === "cyclorama_white") {
    if (hasLinear) {
      const base = ctx.createLinearGradient(0, 0, 0, height);
      base.addColorStop(0, "#eef1f7");
      base.addColorStop(0.5, "#ffffff");
      base.addColorStop(0.76, "#e5eaf3");
      base.addColorStop(1, "#cbd3e2");
      ctx.fillStyle = base;
    } else {
      ctx.fillStyle = "#eef1f7";
    }
    ctx.fillRect(0, 0, width, height);

    // 柔らかなオーバーヘッド・ソフトボックス光
    drawRadialGlow(
      ctx,
      width * 0.5,
      height * 0.24,
      0,
      maxDim * 0.56,
      [
        [0, "rgba(255, 255, 255, 0.78)"],
        [0.55, "rgba(246, 249, 255, 0.26)"],
        [1, "rgba(255, 255, 255, 0)"],
      ],
      width,
      height,
    );
    // ホリゾント湾曲のほのかな陰影帯
    if (hasLinear) {
      const cove = ctx.createLinearGradient(0, height * 0.44, 0, height * 0.64);
      cove.addColorStop(0, "rgba(180, 192, 212, 0)");
      cove.addColorStop(0.5, "rgba(176, 188, 210, 0.16)");
      cove.addColorStop(1, "rgba(180, 192, 212, 0)");
      ctx.fillStyle = cove;
      ctx.fillRect(0, height * 0.44, width, height * 0.2);
    }
    return;
  }

  if (backdropId === "cyber_neon") {
    if (hasLinear) {
      const base = ctx.createLinearGradient(0, 0, 0, height);
      base.addColorStop(0, "#070614");
      base.addColorStop(0.42, "#130d31");
      base.addColorStop(0.56, "#1f1247");
      base.addColorStop(0.72, "#100c24");
      base.addColorStop(1, "#070712");
      ctx.fillStyle = base;
    } else {
      ctx.fillStyle = "#120d2e";
    }
    ctx.fillRect(0, 0, width, height);

    // シアン＆マゼンタのデュアル地平線リム発光
    drawRadialGlow(
      ctx,
      width * 0.26,
      height * 0.52,
      0,
      maxDim * 0.48,
      [
        [0, "rgba(0, 232, 255, 0.34)"],
        [0.45, "rgba(0, 148, 255, 0.12)"],
        [1, "rgba(0, 0, 0, 0)"],
      ],
      width,
      height,
    );
    drawRadialGlow(
      ctx,
      width * 0.74,
      height * 0.48,
      0,
      maxDim * 0.48,
      [
        [0, "rgba(255, 42, 206, 0.34)"],
        [0.45, "rgba(168, 32, 230, 0.12)"],
        [1, "rgba(0, 0, 0, 0)"],
      ],
      width,
      height,
    );

    // 地平線ネオンライン
    if (hasLinear) {
      const horizonY = height * 0.54;
      const lineGrad = ctx.createLinearGradient(0, horizonY, width, horizonY);
      lineGrad.addColorStop(0, "rgba(0, 232, 255, 0)");
      lineGrad.addColorStop(0.28, "rgba(0, 238, 255, 0.58)");
      lineGrad.addColorStop(0.72, "rgba(255, 58, 214, 0.58)");
      lineGrad.addColorStop(1, "rgba(255, 58, 214, 0)");
      ctx.fillStyle = lineGrad;
      ctx.fillRect(0, horizonY - 1, width, 2.5);
    }
    return;
  }

  if (backdropId === "sunset_sky") {
    if (hasLinear) {
      const base = ctx.createLinearGradient(0, 0, 0, height);
      base.addColorStop(0, "#191535");
      base.addColorStop(0.28, "#4b2957");
      base.addColorStop(0.47, "#b6484e");
      base.addColorStop(0.58, "#f08c42");
      base.addColorStop(0.68, "#3a2232");
      base.addColorStop(1, "#140e18");
      ctx.fillStyle = base;
    } else {
      ctx.fillStyle = "#4b2957";
    }
    ctx.fillRect(0, 0, width, height);

    // 低い太陽の暖かい地平線ハロー
    drawRadialGlow(
      ctx,
      width * 0.52,
      height * 0.56,
      0,
      maxDim * 0.42,
      [
        [0, "rgba(255, 224, 152, 0.52)"],
        [0.35, "rgba(255, 146, 74, 0.24)"],
        [1, "rgba(0, 0, 0, 0)"],
      ],
      width,
      height,
    );
    return;
  }

  if (backdropId === "product_stage") {
    if (hasLinear) {
      const base = ctx.createLinearGradient(0, 0, 0, height);
      base.addColorStop(0, "#131720");
      base.addColorStop(0.54, "#1e2533");
      base.addColorStop(0.74, "#131822");
      base.addColorStop(1, "#0b0d13");
      ctx.fillStyle = base;
    } else {
      ctx.fillStyle = "#161b25";
    }
    ctx.fillRect(0, 0, width, height);

    // 展示台真上のリムスポットライト
    drawRadialGlow(
      ctx,
      width * 0.5,
      height * 0.24,
      0,
      maxDim * 0.58,
      [
        [0, "rgba(196, 220, 255, 0.24)"],
        [0.48, "rgba(96, 128, 178, 0.1)"],
        [1, "rgba(0, 0, 0, 0)"],
      ],
      width,
      height,
    );
    // 周辺ビネット
    drawRadialGlow(
      ctx,
      width * 0.5,
      height * 0.5,
      maxDim * 0.34,
      maxDim * 0.78,
      [
        [0, "rgba(0, 0, 0, 0)"],
        [1, "rgba(4, 6, 10, 0.52)"],
      ],
      width,
      height,
    );
    return;
  }

  // studio_dark（既定スタジオ暗幕：照明リグの微妙な色調にも追従）
  const topHex = studioRig?.backdropTopHex ?? "#1c202a";
  const bottomHex = studioRig?.backdropBottomHex ?? "#0a0c10";
  if (hasLinear) {
    const base = ctx.createLinearGradient(0, 0, 0, height);
    base.addColorStop(0, topHex);
    base.addColorStop(0.58, bottomHex);
    base.addColorStop(1, "#090b0f");
    ctx.fillStyle = base;
  } else {
    ctx.fillStyle = bottomHex;
  }
  ctx.fillRect(0, 0, width, height);

  // 放射状スポットライトスイープ
  drawRadialGlow(
    ctx,
    width * 0.5,
    height * 0.36,
    0,
    maxDim * 0.62,
    [
      [0, "rgba(104, 128, 168, 0.24)"],
      [0.48, "rgba(46, 56, 78, 0.1)"],
      [1, "rgba(0, 0, 0, 0)"],
    ],
    width,
    height,
  );
  // 繊細な周辺ビネット
  drawRadialGlow(
    ctx,
    width * 0.5,
    height * 0.5,
    maxDim * 0.35,
    maxDim * 0.8,
    [
      [0, "rgba(0, 0, 0, 0)"],
      [1, "rgba(0, 0, 0, 0.46)"],
    ],
    width,
    height,
  );
}

function drawProductStagePedestal(
  ctx: CanvasRenderingContext2D,
  viewProj: Mat4,
  width: number,
  height: number,
): boolean {
  const segments = 36;
  const outerRadius = 2.65;
  const innerRadius = 2.25;
  const baseY = -0.14;

  const topRing: Array<{ x: number; y: number }> = [];
  const lowerRing: Array<{ x: number; y: number }> = [];
  const innerRing: Array<{ x: number; y: number }> = [];

  for (let i = 0; i < segments; i += 1) {
    const theta = (i / segments) * Math.PI * 2;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    const pTop = projectPoint(
      viewProj,
      { x: cos * outerRadius, y: 0, z: sin * outerRadius },
      width,
      height,
    );
    const pLow = projectPoint(
      viewProj,
      { x: cos * outerRadius, y: baseY, z: sin * outerRadius },
      width,
      height,
    );
    const pIn = projectPoint(
      viewProj,
      { x: cos * innerRadius, y: 0.005, z: sin * innerRadius },
      width,
      height,
    );
    if (!pTop.visible || !pLow.visible || !pIn.visible) {
      return false;
    }
    topRing.push({ x: pTop.x, y: pTop.y });
    lowerRing.push({ x: pLow.x, y: pLow.y });
    innerRing.push({ x: pIn.x, y: pIn.y });
  }

  // 台座側面スカート
  ctx.beginPath();
  ctx.moveTo(lowerRing[0].x, lowerRing[0].y);
  for (let i = 1; i < lowerRing.length; i += 1) {
    ctx.lineTo(lowerRing[i].x, lowerRing[i].y);
  }
  ctx.closePath();
  ctx.fillStyle = "rgba(14, 18, 26, 0.82)";
  ctx.fill();

  // 台座天板
  ctx.beginPath();
  ctx.moveTo(topRing[0].x, topRing[0].y);
  for (let i = 1; i < topRing.length; i += 1) {
    ctx.lineTo(topRing[i].x, topRing[i].y);
  }
  ctx.closePath();
  const center = projectPoint(viewProj, { x: 0, y: 0, z: 0 }, width, height);
  if (center.visible && typeof ctx.createRadialGradient === "function") {
    const rEst = Math.max(24, Math.hypot(topRing[0].x - center.x, topRing[0].y - center.y));
    const topGrad = ctx.createRadialGradient(center.x, center.y, 4, center.x, center.y, rEst);
    topGrad.addColorStop(0, "rgba(74, 92, 126, 0.56)");
    topGrad.addColorStop(0.68, "rgba(38, 46, 64, 0.72)");
    topGrad.addColorStop(1, "rgba(22, 27, 38, 0.86)");
    ctx.fillStyle = topGrad;
  } else {
    ctx.fillStyle = "rgba(42, 50, 68, 0.74)";
  }
  ctx.fill();
  ctx.strokeStyle = "rgba(154, 192, 255, 0.42)";
  ctx.lineWidth = 1.4;
  ctx.stroke();

  // 内側ターンテーブル装飾リング
  ctx.beginPath();
  ctx.moveTo(innerRing[0].x, innerRing[0].y);
  for (let i = 1; i < innerRing.length; i += 1) {
    ctx.lineTo(innerRing[i].x, innerRing[i].y);
  }
  ctx.closePath();
  ctx.strokeStyle = "rgba(130, 166, 224, 0.24)";
  ctx.lineWidth = 1;
  ctx.stroke();

  return true;
}

function drawFloorReflections(
  ctx: CanvasRenderingContext2D,
  objects: readonly Scene3DFloorObjectInput[],
  viewProj: Mat4,
  width: number,
  height: number,
  floorReflection: number,
  isLightBackdrop: boolean,
): number {
  const strength = clampNumber(floorReflection, 0, 0.85);
  if (strength <= 0.005) return 0;

  interface ReflectionTri {
    points: readonly [
      readonly [number, number],
      readonly [number, number],
      readonly [number, number],
    ];
    depth: number;
    fillStyle: string;
  }

  const reflectedTris: ReflectionTri[] = [];

  for (const obj of objects) {
    if (!obj.visible || obj.material.opacity <= 0.01) continue;
    const modelMatrix = mat4FromTransform(obj.transform);
    const worldVerts = obj.mesh.vertices.map((v) => mat4TransformPoint(modelMatrix, v));
    const baseRgb = hexToRgb(obj.material.baseColorHex);
    const tintMul = isLightBackdrop ? 0.78 : 0.68;

    for (const [i0, i1, i2] of obj.mesh.triangles) {
      const w0 = worldVerts[i0];
      const w1 = worldVerts[i1];
      const w2 = worldVerts[i2];
      if (!w0 || !w1 || !w2) continue;

      const avgY = (w0.y + w1.y + w2.y) / 3;
      if (avgY < -0.05) continue;

      // 床面からの高さが上がるほど映り込みが自然に減衰する
      const heightFade = clampNumber(1 - Math.max(0, avgY) / 3.4, 0, 1);
      const triAlpha = strength * heightFade * heightFade * 0.58 * obj.material.opacity;
      if (triAlpha <= 0.012) continue;

      const p0 = projectPoint(viewProj, { x: w0.x, y: -Math.max(0, w0.y), z: w0.z }, width, height);
      const p1 = projectPoint(viewProj, { x: w1.x, y: -Math.max(0, w1.y), z: w1.z }, width, height);
      const p2 = projectPoint(viewProj, { x: w2.x, y: -Math.max(0, w2.y), z: w2.z }, width, height);
      if (!p0.visible || !p1.visible || !p2.visible) continue;

      const r = Math.round(clampNumber(baseRgb.r * tintMul, 0, 255));
      const g = Math.round(clampNumber(baseRgb.g * tintMul, 0, 255));
      const b = Math.round(clampNumber(baseRgb.b * tintMul + (isLightBackdrop ? 0 : 12), 0, 255));

      reflectedTris.push({
        points: [
          [p0.x, p0.y],
          [p1.x, p1.y],
          [p2.x, p2.y],
        ],
        depth: (p0.depth + p1.depth + p2.depth) / 3,
        fillStyle: rgbToCss({ r, g, b }, triAlpha),
      });
    }
  }

  reflectedTris.sort((a, b) => b.depth - a.depth);
  for (const tri of reflectedTris) {
    const [[x0, y0], [x1, y1], [x2, y2]] = tri.points;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.closePath();
    ctx.fillStyle = tri.fillStyle;
    ctx.fill();
  }

  return reflectedTris.length;
}

function drawContactShadows(
  ctx: CanvasRenderingContext2D,
  objects: readonly Scene3DFloorObjectInput[],
  viewProj: Mat4,
  width: number,
  height: number,
  shadowOpacity: number,
  shadowBlur: number,
  isLightBackdrop: boolean,
): number {
  const opacity = clampNumber(shadowOpacity, 0, 1);
  if (opacity <= 0.005) return 0;

  const blur = clampNumber(shadowBlur, 0, 1);
  const shadowRgb = isLightBackdrop ? "22, 30, 46" : "0, 0, 0";
  let drawn = 0;

  for (const obj of objects) {
    if (!obj.visible || obj.material.opacity <= 0.01 || obj.mesh.vertices.length === 0) {
      continue;
    }

    const modelMatrix = mat4FromTransform(obj.transform);
    const worldVerts = obj.mesh.vertices.map((v) => mat4TransformPoint(modelMatrix, v));
    const bounds = computeMeshBounds({
      name: obj.id,
      vertices: worldVerts,
      triangles: [],
    });

    const centerX = (bounds.min.x + bounds.max.x) * 0.5;
    const centerZ = (bounds.min.z + bounds.max.z) * 0.5;
    const elevation = Math.max(0, bounds.min.y);
    const spreadScale = 1 + blur * 0.55 + elevation * 0.24;
    const halfX = Math.max(0.35, bounds.size.x * 0.54) * spreadScale;
    const halfZ = Math.max(0.28, bounds.size.z * 0.54) * spreadScale;

    const pCenter = projectPoint(viewProj, { x: centerX, y: 0.002, z: centerZ }, width, height);
    const pEdgeX = projectPoint(
      viewProj,
      { x: centerX + halfX, y: 0.002, z: centerZ },
      width,
      height,
    );
    const pEdgeZ = projectPoint(
      viewProj,
      { x: centerX, y: 0.002, z: centerZ + halfZ },
      width,
      height,
    );
    if (!pCenter.visible || !pEdgeX.visible || !pEdgeZ.visible) continue;

    const dxX = pEdgeX.x - pCenter.x;
    const dyX = pEdgeX.y - pCenter.y;
    const dxZ = pEdgeZ.x - pCenter.x;
    const dyZ = pEdgeZ.y - pCenter.y;

    const rx = clampNumber(Math.hypot(dxX, dxZ), 12, width * 0.85);
    const ry = clampNumber(Math.hypot(dyX, dyZ), 5, height * 0.55);

    const heightFade = 1 / (1 + elevation * 0.42);
    const effectiveOpacity = clampNumber(opacity * heightFade * obj.material.opacity, 0, 0.92);
    if (effectiveOpacity <= 0.01) continue;

    const innerStop = lerpNumber(0.62, 0.16, blur);

    if (
      typeof ctx.save === "function" &&
      typeof ctx.restore === "function" &&
      typeof ctx.translate === "function" &&
      typeof ctx.scale === "function" &&
      typeof ctx.createRadialGradient === "function"
    ) {
      ctx.save();
      ctx.translate(pCenter.x, pCenter.y);
      ctx.scale(rx, ry);
      const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      grad.addColorStop(0, `rgba(${shadowRgb}, ${effectiveOpacity.toFixed(3)})`);
      grad.addColorStop(innerStop, `rgba(${shadowRgb}, ${(effectiveOpacity * 0.52).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${shadowRgb}, 0)`);
      ctx.beginPath();
      ctx.arc(0, 0, 1, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();

      // 床面直下の締まったアンビエントオクルージョン芯（接地感強調）
      if (elevation < 0.45) {
        const aoAlpha = clampNumber(effectiveOpacity * (1 - elevation / 0.45) * 0.55, 0, 0.72);
        const aoGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, 0.58);
        aoGrad.addColorStop(0, `rgba(${shadowRgb}, ${aoAlpha.toFixed(3)})`);
        aoGrad.addColorStop(1, `rgba(${shadowRgb}, 0)`);
        ctx.beginPath();
        ctx.arc(0, 0, 0.58, 0, Math.PI * 2);
        ctx.fillStyle = aoGrad;
        ctx.fill();
      }
      ctx.restore();
    } else {
      // 最小モック Canvas 環境向けの安全フォールバック
      ctx.beginPath();
      ctx.arc(pCenter.x, pCenter.y, Math.max(6, (rx + ry) * 0.5), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${shadowRgb}, ${(effectiveOpacity * 0.55).toFixed(3)})`;
      ctx.fill();
    }

    drawn += 1;
  }

  return drawn;
}

/**
 * 選択された環境背景・プロダクト展示台・床映り込み・接地影を一括描画する。
 * `backdropId === "transparent"` かつ `renderTarget === "export"` の場合は背景を一切塗らず完全透過 (alpha=0) を保持する。
 */
export function renderScene3DBackdropAndFloor(
  ctx: CanvasRenderingContext2D,
  params: {
    width: number;
    height: number;
    environment: Scene3DEnvironmentConfig;
    backgroundMode: "studio" | "transparent" | "checker" | "image";
    imageSource?: CanvasImageSource | null;
    studioRig?: StudioLightingRig | null;
    viewProj: Mat4;
    objects: readonly Scene3DFloorObjectInput[];
    renderTarget?: Scene3DRenderTarget;
    /** 接地影・床映り込みのみ後段で描画したい場合に指定（既定: "all"） */
    phase?: "backdrop_only" | "floor_effects_only" | "all";
  },
): Scene3DBackdropAndFloorResult {
  const {
    width,
    height,
    environment,
    backgroundMode,
    imageSource,
    studioRig,
    viewProj,
    objects,
    renderTarget = "viewport",
    phase = "all",
  } = params;

  const preset = getScene3DBackdropPreset(environment.backdropId);
  const isTransparentExport =
    backgroundMode === "transparent" ||
    (renderTarget === "export" &&
      (backgroundMode === "checker" ||
        (backgroundMode === "studio" && environment.backdropId === "transparent")));

  let backdropDrawn = false;
  let pedestalDrawn = false;

  if (phase === "backdrop_only" || phase === "all") {
    if (backgroundMode === "image") {
      if (renderTarget === "viewport") {
        drawCheckerPattern(ctx, width, height);
      }
      if (imageSource && typeof ctx.drawImage === "function") {
        ctx.drawImage(imageSource, 0, 0, width, height);
        backdropDrawn = true;
      }
    } else if (backgroundMode === "checker") {
      if (renderTarget === "viewport") {
        drawCheckerPattern(ctx, width, height);
        backdropDrawn = true;
      }
    } else if (backgroundMode === "studio") {
      if (environment.backdropId === "transparent") {
        if (renderTarget === "viewport") {
          drawCheckerPattern(ctx, width, height);
          backdropDrawn = true;
        }
      } else {
        drawStudioBackdropPreset(ctx, width, height, environment.backdropId, studioRig);
        backdropDrawn = true;
        if (environment.backdropId === "product_stage") {
          pedestalDrawn = drawProductStagePedestal(ctx, viewProj, width, height);
        }
      }
    }
  }

  let reflectionTriangleCount = 0;
  let contactShadowCount = 0;

  if (phase === "floor_effects_only" || phase === "all") {
    if (environment.floorReflection > 0.005) {
      reflectionTriangleCount = drawFloorReflections(
        ctx,
        objects,
        viewProj,
        width,
        height,
        environment.floorReflection,
        preset.isLight && backgroundMode === "studio",
      );
    }

    if (environment.contactShadowEnabled && environment.shadowOpacity > 0.005) {
      contactShadowCount = drawContactShadows(
        ctx,
        objects,
        viewProj,
        width,
        height,
        environment.shadowOpacity,
        environment.shadowBlur,
        preset.isLight && backgroundMode === "studio",
      );
    }
  }

  return {
    backdropDrawn,
    transparentExport: isTransparentExport,
    pedestalDrawn,
    contactShadowCount,
    reflectionTriangleCount,
  };
}

/**
 * 3D 立体文字の多層押し出し厚み・側面陰影グラデーション・輪郭リム発光を描画する純粋ヘルパー。
 * ライブビューポートと書き出し／送出の双方で同一の計算を用いる。
 */
export function render3DTextExtrusion(
  ctx: CanvasRenderingContext2D,
  params: Render3DTextExtrusionParams,
): Render3DTextExtrusionResult {
  const {
    triangles,
    extrudeDepth,
    sideShade,
    rimGlow,
    stepScreenX,
    stepScreenY,
    rimColorHex,
    phase = "all",
  } = params;

  if (triangles.length === 0) {
    return { layerPasses: 0, trianglesDrawn: 0, rimGlowDrawn: false };
  }

  const clampedDepth = Math.round(clampNumber(extrudeDepth, 0, 24));
  const clampedSideShade = clampNumber(sideShade, 0, 1);
  const clampedRimGlow = clampNumber(rimGlow, 0, 1);

  const frontCaps = triangles.filter((t) => t.isFrontCap);
  const sourceTriangles = frontCaps.length > 0 ? frontCaps : triangles;

  let layerPasses = 0;
  let trianglesDrawn = 0;
  let rimGlowDrawn = false;

  if ((phase === "back_layers" || phase === "all") && clampedDepth > 0) {
    ctx.lineJoin = "round";
    for (let layer = clampedDepth; layer >= 1; layer -= 1) {
      const t = layer / clampedDepth;
      const offsetX = stepScreenX * layer;
      const offsetY = stepScreenY * layer;
      // 奥の層ほど sideShade に応じて陰影を強め、立体的な押し出し厚みと面取り感を出す
      const shadeMul = clampNumber(1 - clampedSideShade * (0.24 + 0.66 * t), 0.08, 1);
      layerPasses += 1;

      for (const tri of sourceTriangles) {
        const [[x0, y0], [x1, y1], [x2, y2]] = tri.points;
        const r = Math.round(clampNumber(tri.shadedRgb.r * shadeMul, 0, 255));
        const g = Math.round(clampNumber(tri.shadedRgb.g * shadeMul, 0, 255));
        const b = Math.round(clampNumber(tri.shadedRgb.b * shadeMul, 0, 255));
        const style = rgbToCss({ r, g, b }, tri.opacity);

        ctx.beginPath();
        ctx.moveTo(x0 + offsetX, y0 + offsetY);
        ctx.lineTo(x1 + offsetX, y1 + offsetY);
        ctx.lineTo(x2 + offsetX, y2 + offsetY);
        ctx.closePath();
        ctx.fillStyle = style;
        ctx.fill();
        ctx.strokeStyle = style;
        ctx.lineWidth = 0.7;
        ctx.stroke();
        trianglesDrawn += 1;
      }
    }
  }

  if ((phase === "rim_glow" || phase === "all") && clampedRimGlow > 0.01) {
    const rimRgb = hexToRgb(rimColorHex);
    const brightR = Math.round(lerpNumber(rimRgb.r, 255, 0.55));
    const brightG = Math.round(lerpNumber(rimRgb.g, 255, 0.55));
    const brightB = Math.round(lerpNumber(rimRgb.b, 255, 0.55));
    const strokeAlpha = clampNumber(0.18 + clampedRimGlow * 0.62, 0.1, 0.85);
    const rimStroke = rgbToCss({ r: brightR, g: brightG, b: brightB }, strokeAlpha);

    const hasSave = typeof ctx.save === "function" && typeof ctx.restore === "function";
    if (hasSave) {
      ctx.save();
    }
    if ("shadowColor" in ctx && "shadowBlur" in ctx) {
      ctx.shadowColor = rgbToCss(
        { r: brightR, g: brightG, b: brightB },
        clampNumber(clampedRimGlow * 0.85, 0, 0.9),
      );
      ctx.shadowBlur = Math.round(2 + clampedRimGlow * 12);
    }

    ctx.strokeStyle = rimStroke;
    ctx.lineWidth = 0.65 + clampedRimGlow * 1.15;
    ctx.lineJoin = "round";
    for (const tri of sourceTriangles) {
      const [[x0, y0], [x1, y1], [x2, y2]] = tri.points;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.closePath();
      ctx.stroke();
    }

    if (hasSave) {
      ctx.restore();
    } else if ("shadowBlur" in ctx) {
      ctx.shadowBlur = 0;
    }
    rimGlowDrawn = true;
  }

  return { layerPasses, trianglesDrawn, rimGlowDrawn };
}
